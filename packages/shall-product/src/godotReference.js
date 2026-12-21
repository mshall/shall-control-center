// Full three-level Lantern Meadows reference game intended for real Godot 4.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const ARABIC_FONT = fileURLToPath(new URL('../../../assets/fonts/NotoSansArabic-Regular.ttf', import.meta.url));
const ARABIC_FONT_OFL = fileURLToPath(new URL('../../../assets/fonts/NotoSansArabic-OFL.txt', import.meta.url));
// This is a separate, explicit project mode; failure/differences from the web
// slice must be verified with real Godot runs, never claimed from static text.
const LEVELS = [
  { id: 'meadow', title_en: 'First Light', title_ar: 'الضوء الأول', seed: 11, start: { x: 76, y: 190 }, exit: { x: 552, y: 150, w: 62, h: 64 }, walls: [[300,56,26,100],[300,214,26,128],[438,120,26,122]], fireflies: [[166,108],[352,190],[490,262]], shadow: null },
  { id: 'brook', title_en: 'Babbling Brook', title_ar: 'الجدول المتموج', seed: 23, start: { x: 62, y: 282 }, exit: { x: 552, y: 62, w: 62, h: 64 }, walls: [[220,56,28,92],[220,196,28,146],[420,56,28,72],[420,176,28,166],[100,100,100,20]], fireflies: [[160,82],[300,250],[360,90],[520,250]], shadow: { x: 332, y: 164, speed: 36 } },
  { id: 'grove', title_en: 'Moonlit Grove', title_ar: 'الحرج المقمر', seed: 37, start: { x: 64, y: 300 }, exit: { x: 556, y: 278, w: 62, h: 64 }, walls: [[120,56,24,150],[120,250,24,92],[250,56,24,100],[250,200,24,142],[380,56,24,170],[380,270,24,72],[500,120,24,120],[500,280,24,62]], fireflies: [[70,90],[200,160],[300,300],[430,100],[570,80]], shadow: { x: 450, y: 300, speed: 42 } },
];

export function buildGodotReferenceFiles({ title = 'Lantern Meadows' } = {}) {
  const safeTitle = String(title).replace(/[^\p{L}\p{N} .,:;!?()\-]/gu, ' ').trim() || 'Lantern Meadows';
  const projectGodot = ['config_version=5', '', '[application]', `config/name=${JSON.stringify(safeTitle)}`, 'run/main_scene="res://main.tscn"', 'config/features=PackedStringArray("4.8", "GL Compatibility")', '', '[display]', 'window/size/viewport_width=640', 'window/size/viewport_height=460', 'window/size/window_width_override=960', 'window/size/window_height_override=690', 'window/stretch/mode="canvas_items"', '', '[rendering]', 'renderer/rendering_method="gl_compatibility"', 'renderer/rendering_method.mobile="gl_compatibility"', ''].join('\n');
  const mainScene = ['[gd_scene load_steps=2 format=3]', '', '[ext_resource type="Script" path="res://main.gd" id="1"]', '', '[node name="Main" type="Node2D"]', 'script = ExtResource("1")', ''].join('\n');
  const levelsJson = JSON.stringify(JSON.stringify(LEVELS));
  const mainGd = `extends Node2D
const GAME_TITLE = ${JSON.stringify(safeTitle)}
const LEVELS_JSON = ${levelsJson}
const SPEED = 150.0
const PLAYER_R = 11.0
const SAVE_PATH = "user://shall_lantern_reference_v1.cfg"
const PALETTES = {
    "classic": {"bg": "#efe1c4", "ground": "#e2cfa8", "wall": "#5c6b43", "wall_top": "#7a8a5b", "ink": "#3b2b1d", "firefly": "#ffd166", "player": "#c96b32", "exit": "#88663b", "shadow": "#463754"},
    "twilight": {"bg": "#101827", "ground": "#172237", "wall": "#28453f", "wall_top": "#386158", "ink": "#f1e7d8", "firefly": "#ffe39a", "player": "#f19253", "exit": "#6f6b52", "shadow": "#7460a0"},
}
const I18N = {
    "en": {"lights": "Lights", "level": "Level", "time": "Time", "stumbles": "Stumbles", "controls": "Arrows/WASD move · R restart · N next · V variant · L language · M mute · Esc quit", "levelComplete": "Level complete — press N for the next meadow, R to restart.", "allComplete": "Reference slice complete — all three levels cleared. N replays; R resets.", "shadowHit": "A shadow brushed the lantern. Back to the path start.", "variantChanged": "Variant changed — a fresh run begins.", "fps": "fps"},
    "ar": {"lights": "اليراعات", "level": "المستوى", "time": "الوقت", "stumbles": "التعثرات", "controls": "الأسهم/WASD للتحرك · R إعادة · N التالي · V النمط · L اللغة · M كتم · Esc خروج", "levelComplete": "اكتمل المستوى — اضغط N للمرج التالي، وR لإعادة المستوى.", "allComplete": "اكتملت اللعبة المرجعية — أُنجزت المستويات الثلاثة. N يعيد اللعب وR يعيد التعيين.", "shadowHit": "لمس الظل الفانوس. العودة إلى بداية الطريق.", "variantChanged": "تغير النمط — تبدأ جولة جديدة.", "fps": "إطار/ث"},
}
var LEVELS = JSON.parse_string(LEVELS_JSON)
var save_enabled := true
var variant := "classic"
var language := "en"
var fps_value := 0.0
var muted := false
var sound_events := 0
var ui_font: Font = ThemeDB.fallback_font
var touch_dirs: Dictionary = {}
var level_index := 0
var player := Vector2(76, 190)
var collected: Array = []
var completed: Array = []
var stumbles := 0
var elapsed := 0.0
var run_complete := false
var status := "playing"
var shadow_pos := Vector2.ZERO
var has_shadow := false
var message := ""

func _setup_font() -> void:
    if ResourceLoader.exists("res://NotoSansArabic-Regular.ttf"):
        var f = load("res://NotoSansArabic-Regular.ttf")
        if f is Font:
            f.fallbacks = [ThemeDB.fallback_font]
            ui_font = f
            print("SHALL_GODOT_REFERENCE_ARABIC_FONT_OK")
            return
    var raw = FontFile.new()
    if raw.load_dynamic_font("res://NotoSansArabic-Regular.ttf") == OK:
        raw.fallbacks = [ThemeDB.fallback_font]
        ui_font = raw
        print("SHALL_GODOT_REFERENCE_ARABIC_FONT_OK_RAW")

func _ready() -> void:
    _setup_font()
    _load_game()
    print("SHALL_GODOT_REFERENCE_OK: " + GAME_TITLE)
    _publish_trace()
    set_process(true)

func _level() -> Dictionary:
    return LEVELS[level_index]

func _t(key: String) -> String:
    return str(I18N[language].get(key, I18N["en"].get(key, key)))

func _level_title() -> String:
    return str(_level()["title_ar"]) if language == "ar" else str(_level()["title_en"])

func _exit_rect() -> Rect2:
    var e = _level()["exit"]
    return Rect2(float(e["x"]), float(e["y"]), float(e["w"]), float(e["h"]))

func _start_pos() -> Vector2:
    var s = _level()["start"]
    return Vector2(float(s["x"]), float(s["y"]))

func _walls() -> Array:
    var out: Array = []
    for w in _level()["walls"]:
        out.append(Rect2(float(w[0]), float(w[1]), float(w[2]), float(w[3])))
    return out

func _fireflies() -> Array:
    var out: Array = []
    for f in _level()["fireflies"]:
        out.append(Vector2(float(f[0]), float(f[1])))
    return out

func _reset_shadow() -> void:
    var sh = _level()["shadow"]
    if sh == null:
        has_shadow = false
        shadow_pos = Vector2.ZERO
    else:
        has_shadow = true
        shadow_pos = Vector2(float(sh["x"]), float(sh["y"]))

func _circle_hits_rect(cx: float, cy: float, r: float, rect: Rect2) -> bool:
    var nx = clamp(cx, rect.position.x, rect.position.x + rect.size.x)
    var ny = clamp(cy, rect.position.y, rect.position.y + rect.size.y)
    return (cx - nx) * (cx - nx) + (cy - ny) * (cy - ny) < r * r

func _blocked(pos: Vector2) -> bool:
    if pos.x < 20.0 or pos.x > 620.0 or pos.y < 56.0 or pos.y > 342.0:
        return true
    for w in _walls():
        if _circle_hits_rect(pos.x, pos.y, PLAYER_R, w):
            return true
    return false

func _all_collected() -> bool:
    return collected.size() >= _fireflies().size()

func _load_game() -> void:
    _fresh_run(false)
    var cfg = ConfigFile.new()
    if cfg.load(SAVE_PATH) != OK:
        return
    var parsed = JSON.parse_string(str(cfg.get_value("save", "json", "")))
    if typeof(parsed) != TYPE_DICTIONARY or int(parsed.get("version", 0)) != 1:
        return
    var saved_variant = str(parsed.get("variant", "classic"))
    variant = saved_variant if PALETTES.has(saved_variant) else "classic"
    var saved_language = str(parsed.get("language", "en"))
    language = saved_language if I18N.has(saved_language) else "en"
    muted = parsed.get("muted", false) == true
    var saved_level = int(parsed.get("levelIndex", 0))
    level_index = saved_level if saved_level >= 0 and saved_level < LEVELS.size() else 0
    player = _start_pos()
    var sp = parsed.get("player", null)
    if typeof(sp) == TYPE_DICTIONARY and sp.has("x") and sp.has("y") and typeof(sp["x"]) in [TYPE_INT, TYPE_FLOAT] and typeof(sp["y"]) in [TYPE_INT, TYPE_FLOAT]:
        player = Vector2(float(sp["x"]), float(sp["y"]))
        if _blocked(player):
            player = _start_pos()
    collected = []
    for c in parsed.get("collected", []):
        if typeof(c) in [TYPE_INT, TYPE_FLOAT] and int(c) >= 0 and int(c) < _fireflies().size():
            if not collected.has(int(c)):
                collected.append(int(c))
    completed = []
    for c in parsed.get("completedLevels", []):
        if typeof(c) in [TYPE_INT, TYPE_FLOAT] and int(c) >= 0 and int(c) < LEVELS.size():
            if not completed.has(int(c)):
                completed.append(int(c))
    stumbles = max(0, int(parsed.get("stumbles", 0)))
    elapsed = max(0.0, float(parsed.get("elapsedMs", 0.0)) / 1000.0)
    run_complete = parsed.get("runComplete", false) == true
    status = "all_complete" if run_complete else "playing"
    _reset_shadow()

func _save_game() -> void:
    if not save_enabled:
        return
    var cfg = ConfigFile.new()
    cfg.set_value("save", "version", 1)
    cfg.set_value("save", "json", JSON.stringify({"version": 1, "variant": variant, "language": language, "muted": muted, "levelIndex": level_index, "player": {"x": player.x, "y": player.y}, "collected": collected, "completedLevels": completed, "stumbles": stumbles, "elapsedMs": elapsed * 1000.0, "runComplete": run_complete}))
    cfg.save(SAVE_PATH)

func _fresh_run(save_after: bool = true) -> void:
    level_index = 0
    collected = []
    completed = []
    stumbles = 0
    elapsed = 0.0
    run_complete = false
    status = "playing"
    message = ""
    player = _start_pos()
    _reset_shadow()
    if save_after:
        _save_game()
    _publish_trace()
    queue_redraw()

func _load_level(index: int, fresh: bool = true) -> void:
    level_index = clamp(index, 0, LEVELS.size() - 1)
    if fresh:
        player = _start_pos()
        collected = []
        stumbles = 0
        elapsed = 0.0
        status = "playing"
        message = ""
    _reset_shadow()
    _save_game()
    _publish_trace()
    queue_redraw()

func _signal(action_name: String) -> bool:
    if Engine.has_singleton("JavaScriptBridge"):
        var js = Engine.get_singleton("JavaScriptBridge")
        js.eval("window.__shallGodotReferenceSignal = {action: '%s', level: %d, status: '%s'};" % [action_name, level_index, status])
        return true
    return false

func _restart_level() -> void:
    if run_complete:
        _fresh_run()
        _signal("reset_run")
    else:
        _load_level(level_index, true)
        _signal("restart_level")
    print("SHALL_GODOT_REFERENCE_RESTART")

func _next_level() -> void:
    if status == "all_complete":
        _fresh_run()
        _signal("replay_reference")
    elif status == "complete" and level_index < LEVELS.size() - 1:
        _load_level(level_index + 1, true)
        _signal("next_level")
    _publish_trace()
    queue_redraw()

func _complete_level() -> void:
    if not completed.has(level_index):
        completed.append(level_index)
    if level_index == LEVELS.size() - 1:
        run_complete = true
        status = "all_complete"
        message = _t("allComplete")
        print("SHALL_GODOT_REFERENCE_COMPLETE levels=%d stumbles=%d" % [LEVELS.size(), stumbles])
    else:
        status = "complete"
        message = _t("levelComplete")
    _cue_complete(run_complete)
    _save_game()
    print("SHALL_GODOT_REFERENCE_LEVEL_COMPLETE level=%s stumbles=%d" % [str(_level()["id"]), stumbles])
    _publish_trace()

func _stumble() -> void:
    stumbles += 1
    _tone(150.0, 0.22, "sawtooth", 0.045)
    player = _start_pos()
    _reset_shadow()
    message = _t("shadowHit")
    _save_game()
    _publish_trace()

func _publish_trace() -> void:
    if Engine.has_singleton("JavaScriptBridge"):
        var js = Engine.get_singleton("JavaScriptBridge")
        var rem := ""
        for i in range(_fireflies().size()):
            if not collected.has(i):
                rem += str(i) + ","
        var total = _fireflies().size()
        js.eval("window.__shallGodotReferenceTrace = {x: %.3f, y: %.3f, level: %d, levelId: '%s', collected: %d, total: %d, stumbles: %d, status: '%s', done: %s, remaining: [%s], completed: %s, variant: '%s', language: '%s', fps: %.1f, soundEvents: %d, muted: %s};" % [player.x, player.y, level_index, str(_level()["id"]), collected.size(), total, stumbles, status, str(run_complete).to_lower(), rem, str(completed.size()), variant, language, fps_value, sound_events, str(muted).to_lower()])

func _tone(freq: float, duration: float, waveform: String, volume: float) -> void:
    if muted:
        return
    var rate := 22050
    var count := int(duration * rate)
    if count <= 0:
        return
    var data := PackedByteArray()
    data.resize(count * 2)
    for i in range(count):
        var t := float(i) / float(rate)
        var phase := fmod(t * freq, 1.0)
        var value := 0.0
        if waveform == "triangle":
            value = 1.0 - 4.0 * abs(phase - 0.5)
        elif waveform == "sawtooth":
            value = 2.0 * phase - 1.0
        else:
            value = sin(TAU * phase)
        var env := 1.0 - float(i) / float(count)
        data.encode_s16(i * 2, int(clamp(value * environment_volume(volume) * env, -1.0, 1.0) * 32767.0))
    var stream := AudioStreamWAV.new()
    stream.format = AudioStreamWAV.FORMAT_16_BITS
    stream.mix_rate = rate
    stream.stereo = false
    stream.data = data
    if AudioServer.get_driver_name() == "Dummy":
        sound_events += 1
        return
    var player := AudioStreamPlayer.new()
    add_child(player)
    player.stream = stream
    player.volume_db = -3.0
    player.finished.connect(player.queue_free)
    player.play()
    sound_events += 1

func environment_volume(volume: float) -> float:
    return clamp(volume, 0.0, 0.5)

func _cue_collect(index: int) -> void:
    _tone(880.0 + index * 130.0, 0.13, "sine", 0.055)
    _tone(1320.0 + index * 100.0, 0.10, "triangle", 0.035)

func _cue_complete(all_done: bool) -> void:
    if all_done:
        for f in [523.0, 659.0, 784.0, 1047.0]:
            _tone(f, 0.22, "triangle", 0.06)
    else:
        for f in [660.0, 880.0]:
            _tone(f, 0.18, "triangle", 0.06)

func _dpad_rects() -> Dictionary:
    return {"up": Rect2(62, 370, 54, 32), "left": Rect2(28, 406, 54, 32), "down": Rect2(62, 406, 54, 32), "right": Rect2(96, 406, 54, 32)}

func _dpad_at(pos: Vector2) -> Vector2:
    if _dpad_rects()["up"].has_point(pos):
        return Vector2(0, -1)
    if _dpad_rects()["down"].has_point(pos):
        return Vector2(0, 1)
    if _dpad_rects()["left"].has_point(pos):
        return Vector2(-1, 0)
    if _dpad_rects()["right"].has_point(pos):
        return Vector2(1, 0)
    return Vector2.ZERO

func _refresh_touch() -> void:
    var acc := Vector2.ZERO
    for d in touch_dirs.values():
        acc += d
    if acc.length() > 1.0:
        acc = acc.normalized()
    touch_dirs["_sum"] = acc

func _unhandled_input(event: InputEvent) -> void:
    if event is InputEventScreenTouch:
        var key = "t%d" % event.index
        if event.pressed:
            var d = _dpad_at(event.position)
            if d != Vector2.ZERO:
                touch_dirs[key] = d
        else:
            touch_dirs.erase(key)
        _refresh_touch()
    elif event is InputEventMouseButton and event.button_index == MOUSE_BUTTON_LEFT:
        if event.pressed:
            var md = _dpad_at(get_viewport().get_mouse_position())
            if md != Vector2.ZERO:
                touch_dirs["m"] = md
        else:
            touch_dirs.erase("m")
        _refresh_touch()

func _unhandled_key_input(event: InputEvent) -> void:
    if event.pressed and not event.echo:
        if event.keycode == KEY_R:
            _restart_level()
        elif event.keycode == KEY_N:
            _next_level()
        elif event.keycode == KEY_M:
            muted = not muted
            _save_game()
            _signal("toggle_mute")
            print("SHALL_GODOT_REFERENCE_MUTE " + str(muted))
        elif event.keycode == KEY_L:
            language = "ar" if language == "en" else "en"
            message = ""
            _save_game()
            _signal("toggle_language")
            print("SHALL_GODOT_REFERENCE_LANGUAGE " + language)
        elif event.keycode == KEY_V:
            variant = "twilight" if variant == "classic" else "classic"
            _fresh_run()
            message = _t("variantChanged")
            _signal("toggle_variant")

func _process(delta: float) -> void:
    fps_value = Engine.get_frames_per_second()
    if status == "playing":
        elapsed += delta
        var direction: Vector2 = Input.get_vector("ui_left", "ui_right", "ui_up", "ui_down") + touch_dirs.get("_sum", Vector2.ZERO)
        if direction.length() > 1.0:
            direction = direction.normalized()
        var step: Vector2 = direction * SPEED * delta
        var nx = player.x + step.x
        if not _blocked(Vector2(nx, player.y)):
            player.x = nx
        var ny = player.y + step.y
        if not _blocked(Vector2(player.x, ny)):
            player.y = ny
        var fs = _fireflies()
        for i in range(fs.size()):
            if not collected.has(i) and player.distance_to(fs[i]) < 24.0:
                collected.append(i)
                _cue_collect(i)
                _save_game()
        if has_shadow:
            var lv = _level()
            var shadow_speed = float(lv["shadow"]["speed"]) * (1.55 if variant == "twilight" else 1.0)
            var dv = player - shadow_pos
            var dist = dv.length()
            if dist > 0.001:
                shadow_pos += dv / dist * shadow_speed * delta
            if dist < 21.0:
                _stumble()
        if _all_collected() and _circle_hits_rect(player.x, player.y, PLAYER_R, _exit_rect()):
            _complete_level()
        queue_redraw()
    _publish_trace()
    if Input.is_action_just_pressed("ui_cancel"):
        get_tree().quit()

func _exit_tree() -> void:
    _save_game()

func _draw() -> void:
    var p = PALETTES[variant]
    draw_rect(Rect2(0, 0, 640, 460), Color(p["bg"]))
    draw_rect(Rect2(16, 52, 608, 296), Color(p["ground"]))
    for w in _walls():
        draw_rect(Rect2(w.position.x + 3, w.position.y + 5, w.size.x, w.size.y), Color(0.08, 0.06, 0.04, 0.16))
        draw_rect(w, Color(p["wall"]))
        draw_rect(Rect2(w.position.x + 3, w.position.y + 2, w.size.x - 6, 5), Color(p["wall_top"]))
    var ex = _exit_rect()
    if _all_collected():
        draw_circle(ex.get_center(), 45.0, Color(1.0, 0.75, 0.3, 0.25))
    draw_rect(ex, Color(p["exit"]))
    if _all_collected():
        draw_rect(ex.grow(-8), Color("#f6bd4c") if variant == "classic" else Color("#ffbf5a"))
    for i in range(_fireflies().size()):
        if not collected.has(i):
            draw_circle(_fireflies()[i], 9.0, Color(p["firefly"]))
    if has_shadow:
        draw_circle(shadow_pos, 11.0, Color(p["shadow"]))
    draw_circle(player, 12.0, Color(p["player"]))
    draw_string(ui_font, Vector2(20, 22), "%s  |  %s: %d/%d  |  %s %d/%d  |  %s %.1fs  |  %s: %d" % [_level_title(), _t("lights"), collected.size(), _fireflies().size(), _t("level"), level_index + 1, LEVELS.size(), _t("time"), elapsed, _t("stumbles"), stumbles], HORIZONTAL_ALIGNMENT_LEFT, -1, 12, Color(p["ink"]))
    draw_string(ui_font, Vector2(20, 43), _t("controls"), HORIZONTAL_ALIGNMENT_LEFT, -1, 11, Color(p["ink"]))
    draw_string(ui_font, Vector2(500, 43), "%d %s · %.1f ms" % [int(fps_value), _t("fps"), 1000.0 / fps_value if fps_value > 0.0 else 0.0], HORIZONTAL_ALIGNMENT_LEFT, -1, 10, Color(p["ink"]))
    if status == "complete" or status == "all_complete":
        draw_rect(Rect2(66, 140, 508, 86), Color(p["bg"]))
        draw_rect(Rect2(66, 140, 508, 86), Color(p["wall_top"]), false, 1.5)
        draw_string(ui_font, Vector2(86, 174), _t("allComplete") if status == "all_complete" else _t("levelComplete"), HORIZONTAL_ALIGNMENT_LEFT, 468, 20, Color(p["ink"]))
        draw_string(ui_font, Vector2(86, 203), _t("controls"), HORIZONTAL_ALIGNMENT_LEFT, 468, 11, Color(p["ink"]))
    elif message != "":
        draw_rect(Rect2(76, 326, 488, 26), Color(p["bg"]))
        draw_string(ui_font, Vector2(86, 344), message, HORIZONTAL_ALIGNMENT_LEFT, 468, 12, Color(p["ink"]))
    var dp = _dpad_rects()
    for dir in ["up", "left", "down", "right"]:
        var rect: Rect2 = dp[dir]
        var active = touch_dirs.values().has({"up": Vector2(0, -1), "down": Vector2(0, 1), "left": Vector2(-1, 0), "right": Vector2(1, 0)}[dir])
        draw_rect(rect, Color(1.0, 1.0, 1.0, 0.45) if active else Color(0.25, 0.2, 0.15, 0.14))
        draw_rect(rect, Color(p["wall_top"]), false, 1.5)
        var cc = rect.get_center()
        var tri := PackedVector2Array()
        if dir == "up":
            tri = PackedVector2Array([cc + Vector2(0, -7), cc + Vector2(8, 6), cc + Vector2(-8, 6)])
        elif dir == "down":
            tri = PackedVector2Array([cc + Vector2(0, 7), cc + Vector2(-8, -6), cc + Vector2(8, -6)])
        elif dir == "left":
            tri = PackedVector2Array([cc + Vector2(-7, 0), cc + Vector2(6, -8), cc + Vector2(6, 8)])
        else:
            tri = PackedVector2Array([cc + Vector2(7, 0), cc + Vector2(-6, 8), cc + Vector2(-6, -8)])
        draw_colored_polygon(tri, Color(p["ink"]))
    draw_string(ui_font, Vector2(180, 400), "Touch / mouse: hold the arrow buttons to move" if language == "en" else "اللمس / الماوس: استمر بالضغط على الأسهم للتحرك", HORIZONTAL_ALIGNMENT_LEFT, -1, 12, Color(p["ink"]))
    draw_string(ui_font, Vector2(180, 425), "M mute · L language · V variant · R restart · N next", HORIZONTAL_ALIGNMENT_LEFT, -1, 11, Color(p["ink"]))
`;

  const verifyGd = `extends SceneTree
func _init() -> void:
    _run.call_deferred()

func _run() -> void:
    await process_frame
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    scene.save_enabled = false
    scene._fresh_run(false)
    for li in range(scene.LEVELS.size()):
        if scene.level_index != li:
            print("SHALL_GODOT_REFERENCE_SELFTEST_FAIL wrong level index=%d expected=%d" % [scene.level_index, li])
            quit(1)
            return
        for i in range(scene._fireflies().size()):
            scene.player = scene._fireflies()[i]
            scene._process(0.016)
        scene.player = scene._exit_rect().get_center()
        scene._process(0.016)
        if not scene.completed.has(li):
            print("SHALL_GODOT_REFERENCE_SELFTEST_FAIL not completed level=%d collected=%d status=%s" % [li, scene.collected.size(), scene.status])
            quit(1)
            return
        if li < scene.LEVELS.size() - 1:
            scene._next_level()
    var passed = scene.run_complete and scene.completed.size() == 3 and scene.sound_events > 0
    var primary_completed = scene.completed.size()
    var primary_run_complete = scene.run_complete
    var primary_sound_events = scene.sound_events
    scene._fresh_run(false)
    scene._load_level(1, true)
    scene.player = scene.shadow_pos
    scene._process(0.016)
    var shadow_hit_ok = scene.stumbles == 1 and scene.player.distance_to(scene._start_pos()) < 0.01
    passed = passed and shadow_hit_ok
    print("SHALL_GODOT_REFERENCE_SELFTEST_DONE levels=%d completed=%d runComplete=%s stumbles=%d soundEvents=%d shadowHit=%s" % [scene.LEVELS.size(), primary_completed, str(primary_run_complete), scene.stumbles, primary_sound_events, str(shadow_hit_ok)])
    scene.queue_free()
    await process_frame
    quit(0 if passed else 1)
`;
  const readme = `# ${safeTitle} — Godot 4 full reference game\n\nGenerated by Shall Control Center as a separate Godot reference project. It ports the three Lantern Meadows reference levels (Meadow/Brook/Grove), per-level fireflies, walls, exit, wandering shadows, stumbles, timer, classic/twilight palettes and local ConfigFile save/resume to GDScript. No network or external art is used.\n\nRun: \`godot --path .\` · arrows/WASD move, R restarts the current level (or resets at all-complete), N advances after a completed level (or replays after all three), V toggles palette with a fresh run, L toggles English/Arabic UI, M toggles synthesized sound cues, Esc quits.\n\nHeadless logic self-test: \`godot --headless --path . --script res://verify.gd\` → SHALL_GODOT_REFERENCE_SELFTEST_DONE.\n\nKnown parity gaps in this reference port: no external creative asset/cinematic query pipeline. Touch/mouse d-pad added in a lower strip; Arabic UI is bundled with the OFL Noto Sans Arabic font (fallback to Godot default for Latin); FPS readout and synthesized sine/triangle/sawtooth cues with M mute are included. It is a real Godot reference game project, not a store/release build.\n`;
  return { 'project.godot': projectGodot, 'main.tscn': mainScene, 'main.gd': mainGd, 'verify.gd': verifyGd, 'README.md': readme, 'levels.json': JSON.stringify({ source: 'three_level_reference_parity', levels: LEVELS }, null, 2) + '\n', 'NotoSansArabic-Regular.ttf': readFileSync(ARABIC_FONT), 'NotoSansArabic-OFL.txt': readFileSync(ARABIC_FONT_OFL) };
}
