-- Native Messaging bridge. Version 1.3.1 (exact page area + metric fallback)
local B = { tickets = {}, areas = {}, disabled = false, version = "1.3.1" }
local function failure(message) return { ok = false, error = message } end

local function finite(value)
    return type(value) == "number" and value == value and value ~= math.huge and value ~= -math.huge
end

local function number(value)
    if finite(value) then return value end
    if type(value) == "string" then
        local parsed = tonumber(value)
        if finite(parsed) then return parsed end
    end
    return nil
end

local function chromeWindow()
    local app = hs.application.get("com.google.Chrome")
    if not app then return nil, nil end
    return app, hs.window.focusedWindow()
end

local function windowFrame(window)
    local ok, frame = pcall(function() return window:frame() end)
    if not ok or not frame then return nil end
    return frame
end

-- A window keeps the same id; the frame is part of the key so that resizing,
-- moving or switching to a display with another scale invalidates it.
local function signature(window, frame)
    return string.format("%d|%.1f|%.1f|%.1f|%.1f", window:id(), frame.x, frame.y, frame.w, frame.h)
end

local function insideWindow(area, frame)
    if not area then return false end
    if area.w < 200 or area.h < 150 then return false end
    return area.x >= frame.x - 12 and area.y >= frame.y - 12
        and area.x + area.w <= frame.x + frame.w + 12
        and area.y + area.h <= frame.y + frame.h + 12
end

local function geometryOf(element)
    local okPosition, position = pcall(function() return element:attributeValue("AXPosition") end)
    local okSize, size = pcall(function() return element:attributeValue("AXSize") end)
    if not okPosition or not okSize or not position or not size then return nil end
    if size.w < 200 or size.h < 150 then return nil end
    return { x = position.x, y = position.y, w = size.w, h = size.h }
end

-- Chrome exposes the page viewport as AXWebArea (and its scroll container as
-- AXScrollArea), but only once its accessibility tree is built. Collect every
-- candidate in the window, then keep the one that matches the tab's viewport.
local function collectAreas(element, stats, collected)
    if stats.count > 8000 or stats.depth > 40 then return end
    stats.count = stats.count + 1

    local okRole, role = pcall(function() return element:attributeValue("AXRole") end)
    if not okRole or not role then return end

    if role == "AXWebArea" or role == "AXScrollArea" then
        local area = geometryOf(element)
        if area then table.insert(collected, area) end
        -- Never descend into a page: its subtree is the whole document and is
        -- both huge and irrelevant for the viewport geometry.
        return
    end
    if role == "AXToolbar" then return end

    local okChildren, children = pcall(function() return element:attributeValue("AXChildren") end)
    if not okChildren or not children then return end

    stats.depth = stats.depth + 1
    for _, child in ipairs(children) do collectAreas(child, stats, collected) end
    stats.depth = stats.depth - 1
end

local function expectedScale(frame, metrics)
    local outerWidth = number(metrics and metrics.outerWidth)
    if outerWidth and outerWidth >= 100 then
        local candidate = frame.w / outerWidth
        if candidate > 0.5 and candidate < 3 then return candidate end
    end
    return 1
end

local function pickArea(collected, frame, metrics)
    local innerWidth = number(metrics and metrics.innerWidth)
    local innerHeight = number(metrics and metrics.innerHeight)
    local scale = expectedScale(frame, metrics)
    local best, bestScore = nil, math.huge

    for _, area in ipairs(collected) do
        if insideWindow(area, frame) then
            local score
            if innerWidth and innerHeight then
                score = math.abs(area.w - innerWidth * scale) + math.abs(area.h - innerHeight * scale)
            else
                score = -area.w * area.h
            end
            if score < bestScore then best, bestScore = area, score end
        end
    end

    if not best then return nil end
    -- Never trust a candidate that does not match the tab's own viewport; the
    -- side panel has its own page area and must not be clicked into.
    if innerWidth and innerHeight then
        local tolerance = math.max(8, (innerWidth + innerHeight) * 0.05)
        if math.abs(best.w - innerWidth * scale) > tolerance
            or math.abs(best.h - innerHeight * scale) > tolerance then
            return nil
        end
    end
    return best
end

local function areaFromHitTest(frame, metrics)
    -- Even when the window tree is incomplete, asking what is under a point in
    -- the page returns an element whose parents include the page viewport.
    local probes = {
        { x = frame.x + 40, y = frame.y + 160 },
        { x = frame.x + 40, y = frame.y + math.min(frame.h - 60, 320) },
        { x = frame.x + frame.w * 0.35, y = frame.y + frame.h * 0.5 },
    }
    for _, probe in ipairs(probes) do
        local ok, element = pcall(function() return hs.axuielement.systemElementAtPosition(probe.x, probe.y) end)
        if ok and element then
            for _ = 1, 30 do
                local okRole, role = pcall(function() return element:attributeValue("AXRole") end)
                if not okRole or not role then break end
                if role == "AXWebArea" or role == "AXScrollArea" then
                    local area = geometryOf(element)
                    if area and pickArea({ area }, frame, metrics) then return area end
                    break
                end
                local okParent, parent = pcall(function() return element:attributeValue("AXParent") end)
                if not okParent or not parent then break end
                element = parent
            end
        end
    end
    return nil
end

local function areaFromAccessibility(window, frame, metrics, app)
    local okWindow, element = pcall(function() return hs.axuielement.windowElement(window) end)
    if not okWindow or not element then return nil end

    if app then pcall(function() hs.axuielement.applicationElement(app):setAttributeValue("AXManualAccessibility", true) end) end

    for attempt = 1, 5 do
        local collected = {}
        local ok, err = pcall(function() collectAreas(element, { count = 0, depth = 0 }, collected) end)
        if ok then
            local area = pickArea(collected, frame, metrics)
            if area then return area end
            area = areaFromHitTest(frame, metrics)
            if area then return area end
        elseif attempt == 1 then
            print("[Korail] 접근성 트리 읽기 실패: " .. tostring(err))
        end
        if attempt < 5 then
            -- Chrome builds its renderer accessibility tree lazily; it needs a
            -- moment after the first query before the page viewport shows up.
            hs.timer.usleep(250000)
        end
    end
    return nil
end

-- Keeping an accessibility observer open tells Chrome that an assistive client
-- is connected, so the page's accessibility tree (and therefore the exact
-- viewport rectangle) stays available between clicks.
local function ensureObserver()
    local app = hs.application.get("com.google.Chrome")
    if not app then return end
    if B.observer and B.observerPid == app:pid() then return end

    B.observer = nil
    local okApp, axApp = pcall(function() return hs.axuielement.applicationElement(app) end)
    if not okApp or not axApp then return end
    pcall(function() axApp:setAttributeValue("AXManualAccessibility", true) end)

    local okObserver, observer = pcall(function()
        return hs.axuielement.observer.new(axApp, function() end)
    end)
    if okObserver and observer then
        local okStart = pcall(function() observer:start() end)
        if okStart then
            B.observer, B.observerPid = observer, app:pid()
        end
    end
end

-- Fallback: the page reports its own viewport in CSS pixels, so the viewport
-- ends at the bottom of the window and the CSS-pixel -> point factor comes from
-- the window width. This stays correct on any display size, Retina scale and
-- browser zoom, but Chrome may leave a small gap around the page when the side
-- panel is open, so the accessibility result is preferred whenever available.
local function mappingFromMetrics(frame, metrics, viewport)
    local innerWidth = number(metrics and metrics.innerWidth) or number(viewport and viewport.width)
    local innerHeight = number(metrics and metrics.innerHeight) or number(viewport and viewport.height)
    if not innerWidth or not innerHeight or innerWidth < 100 or innerHeight < 100 then return nil end

    local scale = expectedScale(frame, metrics)
    local viewWidth, viewHeight = innerWidth * scale, innerHeight * scale
    if viewWidth > frame.w + 2 or viewHeight > frame.h + 2 then return nil end

    local top = frame.y + frame.h - viewHeight
    if top < frame.y + 20 or top > frame.y + math.min(frame.h * 0.45, 220) then return nil end

    return { x = frame.x, y = top, w = viewWidth, h = viewHeight, scale = scale, source = "metrics" }
end

-- Last resort: assume 100% browser zoom (CSS pixels equal points) and take the
-- viewport height from the page. Never rescale by width: with the side panel
-- open, window width != viewport width and scaling by it moves clicks sideways.
local function mappingFromFrame(frame, viewport)
    local innerHeight = number(viewport and viewport.height)
    local viewHeight, scale, source = nil, 1, "frame"
    if innerHeight and innerHeight > 100 then
        if innerHeight <= frame.h - 20 then
            viewHeight = innerHeight
        else
            -- The page is larger than the window, which only happens when the
            -- browser is zoomed out. Estimate the zoom from the known Chrome
            -- toolbar height; the metrics path is exact, this is a safety net.
            local estimated = frame.h / (innerHeight + 87)
            if estimated > 0.5 and estimated < 1 then
                scale, source = estimated, "frame-zoom"
                viewHeight = innerHeight * scale
            end
        end
    end

    local top = viewHeight and (frame.y + frame.h - viewHeight) or (frame.y + 86)
    return {
        x = frame.x,
        y = top,
        w = math.min(frame.w, (number(viewport and viewport.width) or frame.w) * scale),
        h = viewHeight or (frame.h - 75),
        scale = scale,
        source = source,
    }
end

local function mappingKey(window, frame, metrics)
    return string.format("%s|%.1f|%.1f", signature(window, frame),
        number(metrics and metrics.innerWidth) or 0,
        number(metrics and metrics.innerHeight) or 0) .. string.format("|%.1f|%.1f",
        number(metrics and metrics.outerWidth) or 0, number(metrics and metrics.outerHeight) or 0)
end

local function requestSummary(request)
    local viewport = request.viewport or {}
    local metrics = request.metrics or {}
    local function show(value)
        local parsed = number(value)
        return parsed and string.format("%.0f", parsed) or "-"
    end
    return string.format("vp=%sx%s metrics=%sx%s/%sx%s",
        show(viewport.width), show(viewport.height),
        show(metrics.innerWidth), show(metrics.innerHeight),
        show(metrics.outerWidth), show(metrics.outerHeight))
end

local function mappingFor(window, request)
    local frame = windowFrame(window)
    if not frame then return nil end

    local key = mappingKey(window, frame, request.metrics)
    local cached = B.areas[window:id()]
    local now = hs.timer.secondsSinceEpoch()
    if cached and cached.key == key and now - cached.at < 300 and cached.mapping.source == "accessibility" then
        return cached.mapping, frame
    end

    local app = hs.application.get("com.google.Chrome")
    local area = areaFromAccessibility(window, frame, request.metrics, app)
    local mapping
    if area then
        local innerWidth = number(request.metrics and request.metrics.innerWidth)
            or number(request.viewport and request.viewport.width) or area.w
        mapping = { x = area.x, y = area.y, w = area.w, h = area.h,
            scale = area.w / innerWidth, source = "accessibility" }
        B.areas[window:id()] = { key = key, mapping = mapping, at = now }
    else
        -- Do not cache a guess: the next click retries the accessibility tree.
        B.areas[window:id()] = nil
        mapping = mappingFromMetrics(frame, request.metrics, request.viewport)
            or mappingFromFrame(frame, request.viewport)
    end

    print(string.format("[Korail] 좌표 기준 %s: x=%.0f y=%.0f %.0fx%.0f 배율 %.3f (창 %.0fx%.0f, %s)",
        mapping.source, mapping.x, mapping.y, mapping.w, mapping.h, mapping.scale,
        frame.w, frame.h, requestSummary(request)))
    return mapping, frame
end

local function elementAt(point)
    local ok, element = pcall(function() return hs.axuielement.systemElementAtPosition(point.x, point.y) end)
    if not ok or not element then return nil end
    local okRole, role = pcall(function() return element:attributeValue("AXRole") end)
    local okTitle, title = pcall(function() return element:attributeValue("AXTitle") end)
    return { role = okRole and role or nil, title = okTitle and title or nil }
end

local function pointFor(mapping, request)
    local point = request.point or {}
    local x, y = number(point.x), number(point.y)
    if not x or not y then return nil, "클릭 위치를 확인할 수 없습니다." end

    local innerWidth = number(request.viewport and request.viewport.width)
    local innerHeight = number(request.viewport and request.viewport.height)
    if innerWidth and (x < 0 or x > innerWidth + 1) then return nil, "클릭 위치가 화면 범위를 벗어났습니다." end
    if innerHeight and (y < 0 or y > innerHeight + 1) then return nil, "클릭 위치가 화면 범위를 벗어났습니다." end

    -- Keep the click one point away from the viewport edge so rounding cannot
    -- land on the tab strip or the Chrome toolbar.
    local left, top = mapping.x + 1, mapping.y + 1
    local right, bottom = mapping.x + mapping.w - 1, mapping.y + mapping.h - 1
    return {
        x = math.max(left, math.min(right, mapping.x + x * mapping.scale)),
        y = math.max(top, math.min(bottom, mapping.y + y * mapping.scale)),
    }
end

function B.dispatch(request)
    if type(request) ~= "table" then return failure("잘못된 요청") end
    ensureObserver()

    if request.command == "status" then
        local app = hs.application.frontmostApplication()
        local isChrome = app and app:bundleID() == "com.google.Chrome" or false
        return { ok = true, version = B.version, accessibility = hs.accessibilityState(false),
            disabled = B.disabled, foreground = isChrome, message = "Hammerspoon 연결됨" }
    end

    if request.command == "cancel" then B.tickets = {}; return {ok=true} end
    if request.command == "enable" then B.disabled = false; return {ok=true} end

    if request.command == "activate" then
        local app = hs.application.get("com.google.Chrome")
        if not app then return failure("Chrome을 실행하세요.") end

        local win = hs.window.focusedWindow()
        if not win or win:application():bundleID() ~= "com.google.Chrome" then
            local candidates = app:allWindows()
            win = candidates[1]
            -- Chrome can report window bounds in screen-independent units on a
            -- scaled display, so only use them to choose between several windows.
            local hint = request.window
            if #candidates > 1 and hint and number(hint.left) and number(hint.top) then
                local best, distance = nil, math.huge
                for _, candidate in ipairs(candidates) do
                    local frame = windowFrame(candidate)
                    if frame then
                        local d = math.abs(frame.x - hint.left) + math.abs(frame.y - hint.top)
                        if d < distance then best, distance = candidate, d end
                    end
                end
                if best and distance < 80 then win = best end
            end
        end

        if win then
            app:activate()
            win:focus()
            return {ok = true, windowId = win:id()}
        end
        return failure("코레일 창을 찾지 못했습니다.")
    end

    if request.command == "prepare" then
        local _, window = chromeWindow()
        if not window or window:application():bundleID() ~= "com.google.Chrome" then
            return failure("코레일 Chrome 창이 활성화되어 있지 않습니다.")
        end

        local mapping, frame = mappingFor(window, request)
        if not mapping or not frame then return failure("창 정보를 읽을 수 없습니다.") end

        local point, message = pointFor(mapping, request)
        if not point then return failure(message) end

        B.tickets[request.id] = { point = point, untilTime = hs.timer.secondsSinceEpoch() + 4,
            signature = signature(window, frame), windowId = window:id(), source = mapping.source }
        return { ok = true, id = request.id, area = mapping, point = point }
    end

    if request.command == "commit" then
        local ticket = B.tickets[request.id]
        B.tickets[request.id] = nil
        if not ticket then return failure("만료됨") end
        if hs.timer.secondsSinceEpoch() > ticket.untilTime then return failure("만료됨") end

        -- Click only while the same Chrome window is in front, otherwise the OS
        -- event would land on another application.
        local front = hs.window.focusedWindow()
        if not front or front:application():bundleID() ~= "com.google.Chrome" then
            return failure("코레일 Chrome 창이 활성 상태가 아닙니다.")
        end

        local frame = windowFrame(front)
        if not frame then return failure("창 정보를 읽을 수 없습니다.") end
        if signature(front, frame) ~= ticket.signature then
            return failure("클릭 준비 중 창 크기나 위치가 바뀌었습니다.")
        end

        local under = elementAt(ticket.point)
        hs.mouse.absolutePosition(ticket.point)
        hs.eventtap.leftClick(ticket.point, 150000)
        return { ok = true, clicked = true, point = ticket.point, source = ticket.source, under = under }
    end

    if request.command == "probe" then
        local _, window = chromeWindow()
        if not window or window:application():bundleID() ~= "com.google.Chrome" then
            return failure("코레일 Chrome 창이 활성화되어 있지 않습니다.")
        end
        local mapping, frame = mappingFor(window, request)
        if not mapping then return failure("창 정보를 읽을 수 없습니다.") end
        local point = pointFor(mapping, request)
        if request.move and point then hs.mouse.absolutePosition(point) end
        return { ok = true, area = mapping, point = point, under = point and elementAt(point) or nil,
            window = { x = frame.x, y = frame.y, w = frame.w, h = frame.h } }
    end
    return failure("지원되지 않는 요청")
end

function B.cancel() B.tickets = {} B.areas = {} end
function B.emergencyStop() B.cancel() end
return B
