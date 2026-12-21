// Full three-level Lantern Meadows reference game intended for real Godot 4.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GODOT_REFERENCE_EXTERNAL_QUERY_GD } from './godotReferenceQuery.js';
import { GODOT_REFERENCE_EXTERNAL_VERIFY_GD } from './godotReferenceExternalVerify.js';
import { GODOT_REFERENCE_WORLD_GD, GODOT_REFERENCE_WORLD_VERIFY_GD } from './godotReferenceWorld.js';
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
    "classic": {"bg": "#efe1c4", "ground": "#e2cfa8", "wall": "#5c6b43", "wall_top": "#7a8a5b", "ink": "#3b2b1d", "firefly": "#ffd166", "player": "#c96b32", "lantern": "#ffb347", "exit": "#88663b", "shadow": "#463754"},
    "twilight": {"bg": "#101827", "ground": "#172237", "wall": "#28453f", "wall_top": "#386158", "ink": "#f1e7d8", "firefly": "#ffe39a", "player": "#f19253", "lantern": "#ffd08a", "exit": "#6f6b52", "shadow": "#7460a0"},
}
const I18N = {
    "en": {"lights": "Lights", "level": "Level", "time": "Time", "stumbles": "Stumbles", "controls": "Arrows/WASD move · R restart · N next · V variant · L language · M mute · Esc quit", "levelComplete": "Level complete — press N for the next meadow, R to restart.", "allComplete": "Reference slice complete — all three levels cleared. N replays; R resets.", "shadowHit": "A shadow brushed the lantern. Back to the path start.", "variantChanged": "Variant changed — a fresh run begins.", "fps": "fps", "hints": "M mute · L language · V variant · R restart · N next", "touchHint": "Touch / mouse: hold the arrow buttons to move", "worldLoaded": "Generated world loaded from Creative Studios."},
    "ar": {"lights": "اليراعات", "level": "المستوى", "time": "الوقت", "stumbles": "التعثرات", "controls": "الأسهم/\\u2066WASD\\u2069 للتحرك · \\u2066R\\u2069 إعادة · \\u2066N\\u2069 التالي · \\u2066V\\u2069 النمط · \\u2066L\\u2069 اللغة · \\u2066M\\u2069 كتم · \\u2066Esc\\u2069 خروج", "levelComplete": "اكتمل المستوى — اضغط N للمرج التالي، وR لإعادة المستوى.", "allComplete": "اكتملت اللعبة المرجعية — أُنجزت المستويات الثلاثة. N يعيد اللعب وR يعيد التعيين.", "shadowHit": "لمس الظل الفانوس. العودة إلى بداية الطريق.", "variantChanged": "تغير النمط — تبدأ جولة جديدة.", "fps": "إطار/ث", "hints": "\\u2066M\\u2069 كتم · \\u2066L\\u2069 اللغة · \\u2066V\\u2069 النمط · \\u2066R\\u2069 إعادة · \\u2066N\\u2069 التالي", "touchHint": "اللمس / الماوس: استمر بالضغط على الأسهم للتحرك", "worldLoaded": "تم تحميل عالم مولد من استوديوهات الإبداع."},
}
const ExternalQuery = preload("res://external_query.gd")
const WorldQuery = preload("res://world_query.gd")
var LEVELS = JSON.parse_string(LEVELS_JSON)
var default_levels: Array = []
var world_status := "absent"
var world_reason := ""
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
var draw_count := 0
var external_status: Dictionary = {}
var external_audio: Dictionary = {}
var has_external_audio := false
var external_audio_plays := 0
var external_animation: Dictionary = {}
var has_external_animation := false
var animation_time := 0.0
var external_cinematic: Dictionary = {}
var has_external_cinematic := false
var cinematic_active := false
var cinematic_panel := 0
var cinematic_time := 0.0
var cinematic_finished := false
var cinematic_dismissed := false
var external_character: Dictionary = {}
var has_external_character := false
var external_character_loaded := false
var external_character_texture: ImageTexture = null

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
    default_levels = JSON.parse_string(LEVELS_JSON)
    _setup_font()
    _load_game()
    load_external_query(_query_string())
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

func _apply_world_query(search: String) -> void:
    var parsed: Dictionary = WorldQuery.world_from_query(search)
    var loaded := bool(parsed.get("ok", false))
    if not parsed.get("present", false):
        world_status = "absent"
        world_reason = ""
    elif not loaded:
        world_status = "rejected"
        world_reason = str(parsed.get("reason", "invalid"))
    else:
        world_status = "loaded"
        world_reason = ""
    var had_override: bool = LEVELS.size() == 1 and str(LEVELS[0].get("id", "")) == "generated"
    LEVELS = [parsed["spec"]] if loaded else default_levels
    if loaded or had_override:
        _fresh_run(false)
        if loaded:
            message = _t("worldLoaded")
            _save_game()
    print("SHALL_GODOT_REFERENCE_WORLD " + JSON.stringify({"status": world_status, "reason": world_reason, "levels": LEVELS.size()}))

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

func _trace_state() -> Dictionary:
    var remaining: Array = []
    for i in range(_fireflies().size()):
        if not collected.has(i):
            remaining.append(i)
    var animation_clip = null
    if has_external_animation:
        animation_clip = str(external_animation["clip"])
    var cinematic_scene = null
    if has_external_cinematic:
        cinematic_scene = str(external_cinematic["scene"])
    var shadow_speed = null
    if has_shadow:
        shadow_speed = float(_level()["shadow"]["speed"]) * (1.55 if variant == "twilight" else 1.0)
    return {
        "x": player.x, "y": player.y, "level": level_index, "levelId": str(_level()["id"]),
        "levelTitle": _level_title(), "levelCount": LEVELS.size(), "levelSeed": float(_level().get("seed", 0)),
        "collected": collected.size(), "total": _fireflies().size(), "stumbles": stumbles,
        "status": status, "done": run_complete, "remaining": remaining, "completed": completed.size(),
        "variant": variant, "language": language, "fps": fps_value, "soundEvents": sound_events,
        "muted": muted, "external": external_status, "externalAudioPlays": external_audio_plays,
        "hasCharacter": has_external_character, "characterLoaded": external_character_loaded,
        "animationClip": animation_clip,
        "animationFrames": external_animation.get("keyframes", []).size() if has_external_animation else 0,
        "hasAudioCue": has_external_audio,
        "audioCueFrames": external_audio.get("frequencies", []).size() if has_external_audio else 0,
        "hasCinematic": has_external_cinematic,
        "cinematicShots": external_cinematic.get("panels", []).size() if has_external_cinematic else 0,
        "cinematicScene": cinematic_scene, "cinematicActive": cinematic_active,
        "cinematicPanel": cinematic_panel, "cinematicFinished": cinematic_finished,
        "cinematicDismissed": cinematic_dismissed, "animationTime": animation_time,
        "elapsed": elapsed, "elapsedMs": int(round(elapsed * 1000.0)),
        "hasShadow": has_shadow,
        "shadowX": shadow_pos.x if has_shadow else null,
        "shadowY": shadow_pos.y if has_shadow else null,
        "shadowSpeed": shadow_speed,
        "world": world_status,
        "worldReason": world_reason if world_status == "rejected" else null,
        "draws": draw_count,
    }

func _publish_trace() -> void:
    if Engine.has_singleton("JavaScriptBridge"):
        var js = Engine.get_singleton("JavaScriptBridge")
        js.eval("window.__shallGodotReferenceTrace = " + JSON.stringify(_trace_state()) + ";")

func _query_string() -> String:
    if Engine.has_singleton("JavaScriptBridge"):
        var js = Engine.get_singleton("JavaScriptBridge")
        var value = js.eval("(typeof window !== 'undefined' && window.location) ? window.location.search : ''")
        if typeof(value) == TYPE_STRING:
            return str(value)
    for arg in OS.get_cmdline_user_args():
        if str(arg).begins_with("--shall-query="):
            return str(arg).substr("--shall-query=".length())
    return ""

func _load_character_texture(spec: Dictionary) -> bool:
    var image := Image.new()
    var long_side := maxf(float(spec.get("width", 100.0)), float(spec.get("height", 100.0)))
    var scale := clampf(128.0 / maxf(long_side, 1.0), 0.0625, 8.0)
    var err := image.load_svg_from_string(str(spec["svg"]), scale)
    if err != OK or image.is_empty():
        return false
    if image.get_width() > 2048 or image.get_height() > 2048:
        return false
    var texture := ImageTexture.create_from_image(image)
    if texture == null:
        return false
    external_character_texture = texture
    return true

func load_external_query(search: String) -> Dictionary:
    var parsed: Dictionary = ExternalQuery.parse_query(search)
    _apply_world_query(search)
    external_status = {}
    external_audio = {}
    has_external_audio = false
    external_animation = {}
    has_external_animation = false
    animation_time = 0.0
    external_cinematic = {}
    has_external_cinematic = false
    cinematic_active = false
    cinematic_panel = 0
    cinematic_time = 0.0
    cinematic_finished = false
    cinematic_dismissed = false
    external_character = {}
    has_external_character = false
    external_character_loaded = false
    external_character_texture = null
    for channel in ["audio", "anim", "cine", "character"]:
        var entry: Dictionary = parsed[channel]
        if not entry.get("present", false):
            external_status[channel] = "absent"
            continue
        if not entry.get("ok", false):
            external_status[channel] = "rejected"
            external_status[channel + "Reason"] = str(entry.get("reason", "invalid"))
            continue
        var spec: Dictionary = entry["spec"]
        if channel == "audio":
            external_audio = spec
            has_external_audio = true
            external_status[channel] = "accepted"
        elif channel == "anim":
            external_animation = spec
            has_external_animation = true
            external_status[channel] = "accepted"
        elif channel == "cine":
            external_cinematic = spec
            has_external_cinematic = true
            cinematic_active = true
            external_status[channel] = "accepted"
        elif channel == "character":
            external_character = spec
            has_external_character = true
            external_character_loaded = _load_character_texture(spec)
            external_status[channel] = "loaded" if external_character_loaded else "load_failed"
    print("SHALL_GODOT_REFERENCE_EXTERNAL_QUERY " + JSON.stringify(external_status))
    _publish_trace()
    queue_redraw()
    return external_status

func _play_external_audio() -> bool:
    if not has_external_audio or muted:
        return false
    var rate := 22050
    var freqs: Array = external_audio["frequencies"]
    var slot := (float(external_audio["durationMs"]) / 1000.0) / float(freqs.size())
    var count := int(slot * float(rate))
    if count <= 0:
        return false
    var attack := 0.012
    var waveform := str(external_audio["waveform"])
    var data := PackedByteArray()
    data.resize(count * freqs.size() * 2)
    for n in range(freqs.size()):
        var freq := float(freqs[n])
        for i in range(count):
            var t := float(i) / float(rate)
            var phase := fmod(t * freq, 1.0)
            var value := 0.0
            if waveform == "triangle":
                value = 1.0 - 4.0 * abs(phase - 0.5)
            elif waveform == "sawtooth":
                value = 2.0 * phase - 1.0
            elif waveform == "square":
                value = 1.0 if phase < 0.5 else -1.0
            else:
                value = sin(TAU * phase)
            var env := 0.0001
            if t < attack:
                env = 0.0001 + (0.05 - 0.0001) * (t / attack)
            else:
                env = 0.05 * pow(0.0001 / 0.05, (t - attack) / maxf(0.001, slot - attack))
            data.encode_s16((n * count + i) * 2, int(clamp(value * environment_volume(env), -1.0, 1.0) * 32767.0))
    var stream := AudioStreamWAV.new()
    stream.format = AudioStreamWAV.FORMAT_16_BITS
    stream.mix_rate = rate
    stream.stereo = false
    stream.data = data
    sound_events += 1
    external_audio_plays += 1
    if AudioServer.get_driver_name() == "Dummy":
        return true
    var ap := AudioStreamPlayer.new()
    add_child(ap)
    ap.stream = stream
    ap.volume_db = -3.0
    ap.finished.connect(ap.queue_free)
    ap.play()
    return true

func _animation_transform() -> Dictionary:
    var defaults := {"scaleX": 1.0, "scaleY": 1.0, "translateX": 0.0, "translateY": 0.0, "rotate": 0.0}
    var out: Dictionary = defaults.duplicate()
    if not has_external_animation:
        return out
    var duration := maxf(0.001, float(external_animation["durationMs"]) / 1000.0)
    var t := fmod(animation_time, duration) / duration
    var frames: Array = external_animation["keyframes"]
    var a: Dictionary = frames[0]
    var b: Dictionary = frames[frames.size() - 1]
    for i in range(frames.size() - 1):
        if t >= float(frames[i]["at"]) and t <= float(frames[i + 1]["at"]):
            a = frames[i]
            b = frames[i + 1]
            break
    var span := float(b["at"]) - float(a["at"])
    var f := 0.0
    if span > 0.0:
        f = clampf((t - float(a["at"])) / span, 0.0, 1.0)
    for key in defaults.keys():
        var av = a.get(key, null)
        var da: float = float(defaults[key]) if av == null else float(av)
        var bv = b.get(key, null)
        var db: float = da if bv == null else float(bv)
        out[key] = da + (db - da) * f
    return out

func _draw_player(palette: Dictionary) -> void:
    var tr := _animation_transform()
    draw_set_transform(player + Vector2(float(tr["translateX"]), float(tr["translateY"])), deg_to_rad(float(tr["rotate"])), Vector2(float(tr["scaleX"]), float(tr["scaleY"])))
    if external_character_loaded and external_character_texture != null:
        draw_texture_rect(external_character_texture, Rect2(-23, -23, 46, 46), false)
        draw_circle(Vector2(10, 8), 6.0 + sin(animation_time * 1000.0 / 170.0) * 0.8, Color(palette["lantern"]))
    else:
        draw_circle(Vector2.ZERO, 12.0, Color(palette["player"]))
    draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)

func _draw_cinematic(palette: Dictionary) -> void:
    var panels: Array = external_cinematic["panels"]
    if cinematic_panel < 0 or cinematic_panel >= panels.size():
        return
    var panel: Dictionary = panels[cinematic_panel]
    var box := Rect2(56, 104, 528, 128)
    var box_color := Color(palette["bg"])
    box_color.a = 0.96
    draw_rect(box, box_color)
    draw_rect(box, Color(palette["wall_top"]), false, 2.0)
    var ink := Color(palette["ink"])
    var shot_label := str(panel["shot"])
    if float(panel["shot"]) == floorf(float(panel["shot"])):
        shot_label = str(int(panel["shot"]))
    draw_string(ui_font, Vector2(72, 127), "%s · SHOT %s · %s" % [str(external_cinematic["scene"]).to_upper(), shot_label, str(panel["camera"])], HORIZONTAL_ALIGNMENT_LEFT, 496, 10, ink)
    draw_string(ui_font, Vector2(72, 152), str(panel["title"]), HORIZONTAL_ALIGNMENT_LEFT, 496, 19, ink)
    draw_multiline_string(ui_font, Vector2(72, 174), str(panel["caption"]), HORIZONTAL_ALIGNMENT_LEFT, 496, 13, 2, ink)
    var duration := maxf(0.001, float(panel["durationMs"]) / 1000.0)
    var ratio := clampf(cinematic_time / duration, 0.0, 1.0)
    var track := ink
    track.a = 0.18
    draw_rect(Rect2(72, 214, 496, 4), track)
    draw_rect(Rect2(72, 214, 496.0 * ratio, 4), Color(palette["firefly"]))
    var hint := ink
    hint.a = 0.8
    draw_string(ui_font, Vector2(72, 228), "C dismiss · %d/%d" % [cinematic_panel + 1, panels.size()], HORIZONTAL_ALIGNMENT_LEFT, 496, 9, hint)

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
    if has_external_audio and _play_external_audio():
        return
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
    if language == "ar":
        return {"up": Rect2(524, 370, 54, 32), "left": Rect2(490, 406, 54, 32), "down": Rect2(524, 406, 54, 32), "right": Rect2(558, 406, 54, 32)}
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
    for key in touch_dirs.keys():
        if str(key) == "_sum":
            continue
        acc += touch_dirs[key]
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
        elif event.keycode == KEY_C:
            if has_external_cinematic and cinematic_active:
                cinematic_active = false
                cinematic_dismissed = true
                print("SHALL_GODOT_REFERENCE_CINEMATIC_DISMISSED")
        elif event.keycode == KEY_L:
            language = "ar" if language == "en" else "en"
            message = ""
            touch_dirs.clear()
            _save_game()
            _signal("toggle_language")
            print("SHALL_GODOT_REFERENCE_LANGUAGE " + language)
        elif event.keycode == KEY_V:
            variant = "twilight" if variant == "classic" else "classic"
            _fresh_run()
            message = _t("variantChanged")
            _signal("toggle_variant")
        # Language/mute/cinematic changes must repaint even when the run is no
        # longer "playing" (e.g. toggling L on the completion overlay).
        queue_redraw()

func _process(delta: float) -> void:
    animation_time += delta
    if has_external_cinematic and cinematic_active:
        cinematic_time += delta
        var panels: Array = external_cinematic["panels"]
        while cinematic_active and cinematic_panel < panels.size():
            var panel_duration := maxf(0.001, float(panels[cinematic_panel]["durationMs"]) / 1000.0)
            if cinematic_time < panel_duration:
                break
            cinematic_time -= panel_duration
            cinematic_panel += 1
            if cinematic_panel >= panels.size():
                cinematic_panel = panels.size() - 1
                cinematic_time = 0.0
                cinematic_active = false
                cinematic_finished = true
    fps_value = Engine.get_frames_per_second()
    if status == "playing":
        elapsed += delta
        var wasd_x := (1.0 if Input.is_key_pressed(KEY_D) else 0.0) - (1.0 if Input.is_key_pressed(KEY_A) else 0.0)
        var wasd_y := (1.0 if Input.is_key_pressed(KEY_S) else 0.0) - (1.0 if Input.is_key_pressed(KEY_W) else 0.0)
        var direction: Vector2 = Input.get_vector("ui_left", "ui_right", "ui_up", "ui_down") + Vector2(wasd_x, wasd_y) + touch_dirs.get("_sum", Vector2.ZERO)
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

func _draw_label(pos: Vector2, text: String, width: float, font_size: int, ink: Color) -> void:
    # English stays left-aligned/LTR (unchanged layout); Arabic is explicitly
    # right-aligned/RTL so the HUD, messages and hints read from the right.
    if language == "ar":
        draw_string(ui_font, pos, text, HORIZONTAL_ALIGNMENT_RIGHT, width, font_size, ink, 3, TextServer.DIRECTION_RTL)
    else:
        draw_string(ui_font, pos, text, HORIZONTAL_ALIGNMENT_LEFT, width, font_size, ink, 3, TextServer.DIRECTION_LTR)

func _draw() -> void:
    draw_count += 1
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
    _draw_player(p)
    var ink := Color(p["ink"])
    var hud_line := "%s  |  %s: %d/%d  |  %s %d/%d  |  %s %.1fs  |  %s: %d" % [_level_title(), _t("lights"), collected.size(), _fireflies().size(), _t("level"), level_index + 1, LEVELS.size(), _t("time"), elapsed, _t("stumbles"), stumbles]
    _draw_label(Vector2(20, 22), hud_line, 600, 12, ink)
    _draw_label(Vector2(20, 43), _t("controls"), 600, 11, ink)
    var fps_ms := "%.1f ms" % [1000.0 / fps_value if fps_value > 0.0 else 0.0]
    var fps_line := "%d %s · %s" % [int(fps_value), _t("fps"), fps_ms]
    # The FPS reading is a pure LTR measurement: force LTR direction and keep
    # "18.2 ms" intact. In Arabic it moves to the mirrored (top-left) slot so
    # it never collides with the right-aligned controls line.
    if language == "ar":
        # After Arabic letters bidi converts digits to Arabic numbers, which
        # reorders "16.7 ms" ahead of the label. Isolate the measurement as an
        # explicit LTR run so it stays "16.7 ms" after the Arabic fps word.
        var fps_line_ar := "%d %s · \\u2066%s\\u2069" % [int(fps_value), _t("fps"), fps_ms]
        draw_string(ui_font, Vector2(20, 43), fps_line_ar, HORIZONTAL_ALIGNMENT_LEFT, 180, 10, ink, 3, TextServer.DIRECTION_LTR)
    else:
        draw_string(ui_font, Vector2(500, 43), fps_line, HORIZONTAL_ALIGNMENT_LEFT, 140, 10, ink, 3, TextServer.DIRECTION_LTR)
    if has_external_cinematic and cinematic_active:
        _draw_cinematic(p)
    if status == "complete" or status == "all_complete":
        draw_rect(Rect2(66, 140, 508, 86), Color(p["bg"]))
        draw_rect(Rect2(66, 140, 508, 86), Color(p["wall_top"]), false, 1.5)
        var heading := _t("allComplete") if status == "all_complete" else _t("levelComplete")
        var heading_size := 20
        while heading_size > 12 and ui_font.get_string_size(heading, HORIZONTAL_ALIGNMENT_LEFT, -1, heading_size).x > 468.0:
            heading_size -= 1
        _draw_label(Vector2(86, 174), heading, 468, heading_size, ink)
        _draw_label(Vector2(86, 203), _t("controls"), 468, 11, ink)
    elif message != "":
        draw_rect(Rect2(76, 326, 488, 26), Color(p["bg"]))
        _draw_label(Vector2(86, 344), message, 468, 12, ink)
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
    if language == "ar":
        # Mirrored layout: the d-pad sits on the right, hints occupy the left box.
        _draw_label(Vector2(20, 400), _t("touchHint"), 452, 12, ink)
        _draw_label(Vector2(20, 425), _t("hints"), 452, 11, ink)
    else:
        draw_string(ui_font, Vector2(180, 400), _t("touchHint"), HORIZONTAL_ALIGNMENT_LEFT, 440, 12, ink, 3, TextServer.DIRECTION_LTR)
        draw_string(ui_font, Vector2(180, 425), _t("hints"), HORIZONTAL_ALIGNMENT_LEFT, 440, 11, ink, 3, TextServer.DIRECTION_LTR)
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
    scene.language = "en"
    scene.touch_dirs.clear()
    scene._refresh_touch()
    scene.touch_dirs["probe"] = Vector2(1, 0)
    scene._refresh_touch()
    var touch_press_ok = scene.touch_dirs.get("_sum", Vector2.ZERO).distance_to(Vector2(1, 0)) < 0.001
    scene.touch_dirs.erase("probe")
    scene._refresh_touch()
    var touch_release_ok = scene.touch_dirs.get("_sum", Vector2.ZERO) == Vector2.ZERO
    var en_dpad_ok = scene._dpad_at(Vector2(123, 422)) == Vector2(1, 0) and scene._dpad_at(Vector2(585, 422)) == Vector2.ZERO
    scene.language = "ar"
    var ar_dpad_ok = scene._dpad_at(Vector2(585, 422)) == Vector2(1, 0) and scene._dpad_at(Vector2(517, 422)) == Vector2(-1, 0) and scene._dpad_at(Vector2(123, 422)) == Vector2.ZERO
    scene.language = "en"
    var polish_ok = touch_press_ok and touch_release_ok and en_dpad_ok and ar_dpad_ok
    passed = passed and shadow_hit_ok and polish_ok
    print("SHALL_GODOT_REFERENCE_SELFTEST_DONE levels=%d completed=%d runComplete=%s stumbles=%d soundEvents=%d shadowHit=%s rtlDpad=%s touchRelease=%s" % [scene.LEVELS.size(), primary_completed, str(primary_run_complete), scene.stumbles, primary_sound_events, str(shadow_hit_ok), str(ar_dpad_ok and en_dpad_ok), str(touch_press_ok and touch_release_ok)])
    scene.queue_free()
    await process_frame
    quit(0 if passed else 1)
`;
  const readme = `# ${safeTitle} — Godot 4 full reference game\n\nGenerated by Shall Control Center as a separate Godot reference project. It ports the three Lantern Meadows reference levels (Meadow/Brook/Grove), per-level fireflies, walls, exit, wandering shadows, stumbles, timer, classic/twilight palettes and local ConfigFile save/resume to GDScript. No network access; optional creative payloads arrive only through the page URL query or \`--shall-query\` and are validated locally.\n\nRun: \`godot --path .\` · arrows/WASD move, R restarts the current level (or resets at all-complete), N advances after a completed level (or replays after all three), V toggles palette with a fresh run, L toggles English/Arabic UI, M toggles synthesized sound cues, C dismisses the opening storyboard overlay when active, Esc quits.\n\nHeadless self-tests:\n- \`godot --headless --path . --script res://verify.gd\` → SHALL_GODOT_REFERENCE_SELFTEST_DONE\n- \`godot --headless --path . --script res://verify_external.gd\` → SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_DONE failures=0\n- \`godot --headless --path . --script res://verify_world.gd\` → SHALL_GODOT_REFERENCE_WORLD_SELFTEST_DONE failures=0\n\nExternal creative query pipeline (same field boundaries as game/reference/src/game.js, plus stricter size/UTF-8 checks):\n- Web export reads \`window.location.search\` through JavaScriptBridge; desktop/headless builds accept \`-- --shall-query=<query>\`; tests may call \`load_external_query(search)\`.\n- \`audio\`: base64url(JSON) {waveform: sine|triangle|square|sawtooth, durationMs: 80..4000, frequencies: 1..8 values in 80..4000}. Replaces the default two-tone collect cue with one sequential synthesized cue and counts one soundEvent.\n- \`anim\`: base64url(JSON) {clip: idle|hop|glide, durationMs: 120..6000, keyframes: 2..32 with at 0..1 and optional numeric scaleX, scaleY, translateX, translateY, rotate}. Keyframes are sorted, interpolated and applied to the player drawing.\n- \`cine\`: base64url(JSON) {scene: arrival|lantern|shadow, panels: 1..6 of {title <=160, caption <=200, durationMs: 200..10000, shot, camera <=80}}. Opens as a non-blocking sequential storyboard overlay with title, caption, scene/shot/camera, progress and C-to-dismiss.\n- \`character\`: base64url(SVG), 30..40000 chars, same script/event-handler/href/foreignObject/image/iframe/object/embed/style/animate/use/url()/external-scheme denylist as the web, plus control-character and intrinsic-size checks (max 1024px per side). Rasterized locally with Image.load_svg_from_string and drawn at 46x46 with the lantern; decode failure falls back to the classic player circle.\n- \`world\`: base64url(JSON) {start:{x,y}, exit:{x,y,w,h}, walls:[[x,y,w,h]] (at most 80 after filtering), fireflies:[[x,y]] (1..40 after filtering), shadow, seed}. Same bounds as game.js: start inside a 20 px margin of 640x360, exit inside 640x360, every kept wall 0 < w <= 640 and 0 < h <= 360. Invalid wall/firefly entries are filtered; a valid world replaces the active level list with exactly ONE generated level and resets the run to its start; absent or rejected worlds keep the three built-in levels. Safe parsing: strict base64url/canonical/UTF-8, <=120000 raw base64 chars, <=20000 JSON chars, finite numeric fields; nothing is evaluated. trace.world is absent|loaded|rejected (+ trace.worldReason), and trace.levelCount / levelSeed / shadowX / shadowY / elapsed report the result.\n- Unknown query keys are ignored and query content is never executed. Status values: absent, accepted, rejected (+Reason), loaded or load_failed. window.__shallGodotReferenceTrace exposes external, hasAudioCue, audioCueFrames, externalAudioPlays, animationClip, animationFrames, hasCharacter, characterLoaded, hasCinematic, cinematicShots, cinematicScene, cinematicActive, cinematicPanel, cinematicFinished, cinematicDismissed, elapsed, elapsedMs, hasShadow, shadowX, shadowY, shadowSpeed, world, worldReason, levelCount, levelTitle, levelSeed and draws.\n\nKnown parity gaps in this reference port: the web UI's HTML buttons/selects are replaced by keyboard/touch controls; the synthesized audio envelope approximates the web's attack/decay shape; unlike the web, \`anim\` also applies to the default player circle and \`cine\` shows a sequential panel overlay rather than only flashing the first panel for 5 seconds. Touch/mouse d-pad is in a lower strip; Arabic UI is bundled with the OFL Noto Sans Arabic font (fallback to Godot default for Latin); FPS readout and synthesized sine/triangle/square/sawtooth cues with M mute are included. Arabic UI mirrors the HUD/d-pad to RTL, isolates LTR key tokens, keeps the FPS/ms reading LTR, right-aligns messages/completion text and localizes the bottom hints; English layout is unchanged. It is a real Godot reference game project, not a store/release build.\n`;
  return { 'project.godot': projectGodot, 'main.tscn': mainScene, 'main.gd': mainGd, 'external_query.gd': GODOT_REFERENCE_EXTERNAL_QUERY_GD, 'world_query.gd': GODOT_REFERENCE_WORLD_GD, 'verify.gd': verifyGd, 'verify_external.gd': GODOT_REFERENCE_EXTERNAL_VERIFY_GD, 'verify_world.gd': GODOT_REFERENCE_WORLD_VERIFY_GD, 'README.md': readme, 'levels.json': JSON.stringify({ source: 'three_level_reference_parity', levels: LEVELS }, null, 2) + '\n', 'NotoSansArabic-Regular.ttf': readFileSync(ARABIC_FONT), 'NotoSansArabic-OFL.txt': readFileSync(ARABIC_FONT_OFL) };
}
