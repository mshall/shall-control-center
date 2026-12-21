// Generated GDScript for the Godot reference project's external creative query
// pipeline. Validation mirrors game/reference/src/game.js
// (externalAudioFromQuery / externalAnimationFromQuery /
// externalCinematicFromQuery / externalCharacterFromQuery) while adding strict
// size limits. Query content is only decoded and type-checked; nothing from a
// query is ever evaluated as code.
export const GODOT_REFERENCE_QUERY_LIMITS = Object.freeze({
  maxRawBase64Chars: 120000,
  maxJsonChars: 20000,
  maxCharacterChars: 40000,
  maxCharacterDimensionPx: 1024,
  maxAnimationFrames: 32,
  maxAudioFrequencies: 8,
  maxCinematicPanels: 6,
});

export const GODOT_REFERENCE_EXTERNAL_QUERY_GD = `extends RefCounted
# Pure, safe query validation mirrored from game/reference/src/game.js.
# Query content is decoded and type-checked only; nothing here executes it.

const MAX_RAW_B64 = 120000
const MAX_JSON_TEXT = 20000
const AUDIO_WAVEFORMS = ["sine", "triangle", "square", "sawtooth"]
const ANIMATION_CLIPS = ["idle", "hop", "glide"]
const ANIMATION_KEYS = ["scaleX", "scaleY", "translateX", "translateY", "rotate"]
const CINEMATIC_SCENES = ["arrival", "lantern", "shadow"]

static func _bad(reason: String) -> Dictionary:
    return {"ok": false, "reason": reason, "spec": {}}

static func _finite(value) -> bool:
    return (typeof(value) == TYPE_INT or typeof(value) == TYPE_FLOAT) and is_finite(float(value))

static func decode_base64url(raw: String) -> Dictionary:
    if raw.is_empty():
        return {"ok": false, "reason": "empty_base64"}
    if raw.length() > MAX_RAW_B64:
        return {"ok": false, "reason": "base64_too_long"}
    var b64: String = raw.replace("-", "+").replace("_", "/")
    var shape := RegEx.new()
    shape.compile(r'^[A-Za-z0-9+/]+={0,2}$')
    if shape.search(b64) == null:
        return {"ok": false, "reason": "invalid_base64_chars"}
    if b64.length() % 4 == 1:
        return {"ok": false, "reason": "invalid_base64_length"}
    while b64.length() % 4 != 0:
        b64 += "="
    var bytes: PackedByteArray = Marshalls.base64_to_raw(b64)
    if bytes.is_empty():
        return {"ok": false, "reason": "empty_base64"}
    if Marshalls.raw_to_base64(bytes) != b64:
        return {"ok": false, "reason": "non_canonical_base64"}
    var text: String = bytes.get_string_from_utf8()
    if text.to_utf8_buffer() != bytes:
        return {"ok": false, "reason": "invalid_utf8"}
    return {"ok": true, "text": text, "bytes": bytes}

static func _decode_json(raw: String) -> Dictionary:
    var decoded := decode_base64url(raw)
    if not decoded.get("ok", false):
        return {"ok": false, "reason": str(decoded.get("reason", "invalid_base64"))}
    var text: String = decoded["text"]
    if text.length() > MAX_JSON_TEXT:
        return {"ok": false, "reason": "json_too_long"}
    var parsed = JSON.parse_string(text)
    if typeof(parsed) != TYPE_DICTIONARY:
        return {"ok": false, "reason": "not_json_object"}
    return {"ok": true, "value": parsed}

static func parse_audio(raw: String) -> Dictionary:
    var base := _decode_json(raw)
    if not base.get("ok", false):
        return _bad(str(base.get("reason", "invalid_json")))
    var spec: Dictionary = base["value"]
    var waveform = spec.get("waveform")
    if typeof(waveform) != TYPE_STRING or not AUDIO_WAVEFORMS.has(waveform):
        return _bad("audio_waveform")
    var duration = spec.get("durationMs")
    if not _finite(duration) or float(duration) < 80.0 or float(duration) > 4000.0:
        return _bad("audio_duration")
    var frequencies = spec.get("frequencies")
    if typeof(frequencies) != TYPE_ARRAY or frequencies.is_empty() or frequencies.size() > 8:
        return _bad("audio_frequencies")
    var clean_frequencies: Array = []
    for frequency in frequencies:
        if not _finite(frequency) or float(frequency) < 80.0 or float(frequency) > 4000.0:
            return _bad("audio_frequency_range")
        clean_frequencies.append(float(frequency))
    return {"ok": true, "reason": "", "spec": {"waveform": str(waveform), "durationMs": float(duration), "frequencies": clean_frequencies}}

static func parse_anim(raw: String) -> Dictionary:
    var base := _decode_json(raw)
    if not base.get("ok", false):
        return _bad(str(base.get("reason", "invalid_json")))
    var spec: Dictionary = base["value"]
    var frames = spec.get("keyframes")
    if typeof(frames) != TYPE_ARRAY or frames.size() < 2 or frames.size() > 32:
        return _bad("anim_keyframes")
    var duration = spec.get("durationMs")
    if not _finite(duration) or float(duration) < 120.0 or float(duration) > 6000.0:
        return _bad("anim_duration")
    var clean_frames: Array = []
    var order := 0
    for frame in frames:
        if typeof(frame) != TYPE_DICTIONARY:
            return _bad("anim_keyframe_type")
        var at = frame.get("at")
        if not _finite(at) or float(at) < 0.0 or float(at) > 1.0:
            return _bad("anim_keyframe_at")
        var clean: Dictionary = {"at": float(at), "_order": order}
        order += 1
        for key in ANIMATION_KEYS:
            if frame.has(key) and frame[key] != null:
                if not _finite(frame[key]):
                    return _bad("anim_keyframe_value")
                clean[key] = float(frame[key])
        clean_frames.append(clean)
    var sorter := func(a, b):
        if float(a["at"]) == float(b["at"]):
            return int(a["_order"]) < int(b["_order"])
        return float(a["at"]) < float(b["at"])
    clean_frames.sort_custom(sorter)
    for clean in clean_frames:
        clean.erase("_order")
    var clip = spec.get("clip", "idle")
    if typeof(clip) != TYPE_STRING or not ANIMATION_CLIPS.has(clip):
        clip = "idle"
    return {"ok": true, "reason": "", "spec": {"clip": str(clip), "durationMs": float(duration), "keyframes": clean_frames}}

static func parse_cine(raw: String) -> Dictionary:
    var base := _decode_json(raw)
    if not base.get("ok", false):
        return _bad(str(base.get("reason", "invalid_json")))
    var spec: Dictionary = base["value"]
    var scene = spec.get("scene")
    if typeof(scene) != TYPE_STRING or not CINEMATIC_SCENES.has(scene):
        return _bad("cine_scene")
    var panels = spec.get("panels")
    if typeof(panels) != TYPE_ARRAY or panels.is_empty() or panels.size() > 6:
        return _bad("cine_panels")
    var clean_panels: Array = []
    for i in range(panels.size()):
        var panel = panels[i]
        if typeof(panel) != TYPE_DICTIONARY:
            return _bad("cine_panel_type")
        var title = panel.get("title")
        var caption = panel.get("caption")
        if typeof(title) != TYPE_STRING or typeof(caption) != TYPE_STRING:
            return _bad("cine_panel_text")
        if str(title).length() > 160 or str(caption).length() > 200:
            return _bad("cine_panel_text_length")
        var duration = panel.get("durationMs")
        if not _finite(duration) or float(duration) < 200.0 or float(duration) > 10000.0:
            return _bad("cine_panel_duration")
        var shot = panel.get("shot", i + 1)
        if not _finite(shot):
            shot = i + 1
        var camera = panel.get("camera", "static")
        if typeof(camera) != TYPE_STRING:
            camera = "static"
        else:
            camera = str(camera).substr(0, 80)
        clean_panels.append({"title": str(title), "caption": str(caption), "durationMs": float(duration), "shot": shot, "camera": str(camera)})
    return {"ok": true, "reason": "", "spec": {"scene": str(scene), "panels": clean_panels}}

static func _svg_attribute_number(source: String, attribute: String) -> float:
    var quotes := "[" + String.chr(34) + String.chr(39) + "]"
    var re := RegEx.new()
    re.compile(r'(?i)\\b' + attribute + r'\\s*=\\s*' + quotes + r'\\s*([0-9]+(?:\\.[0-9]+)?)(?:px)?\\s*' + quotes)
    var match := re.search(source)
    if match == null:
        return 0.0
    return float(match.get_string(1))

static func parse_character(raw: String) -> Dictionary:
    var decoded := decode_base64url(raw)
    if not decoded.get("ok", false):
        return _bad(str(decoded.get("reason", "invalid_base64")))
    var svg: String = str(decoded["text"]).strip_edges()
    if svg.length() < 30 or svg.length() > 40000:
        return _bad("character_length")
    var start_re := RegEx.new()
    start_re.compile(r'(?i)^<svg[\\s>]')
    if start_re.search(svg) == null:
        return _bad("character_not_svg")
    var control_re := RegEx.new()
    control_re.compile(r'[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]')
    if control_re.search(svg) != null:
        return _bad("character_control_chars")
    var scanned: String = svg.replace("http://www.w3.org/2000/svg", "").replace("https://www.w3.org/2000/svg", "")
    var unsafe_re := RegEx.new()
    unsafe_re.compile(r'(?i)<script\\b|\\son[a-z]+\\s*=|<(foreignObject|image|iframe|object|embed|style|animate|use)\\b|(?:xlink:)?href\\s*=|url\\s*\\(')
    var scheme_re := RegEx.new()
    scheme_re.compile(r'(?i)https?://')
    if unsafe_re.search(scanned) != null or scheme_re.search(scanned) != null:
        return _bad("character_unsafe_svg")
    var root_re := RegEx.new()
    root_re.compile(r'(?is)<svg\\b[^>]*>')
    var root_match := root_re.search(svg)
    if root_match == null:
        return _bad("character_not_svg")
    var root_tag: String = root_match.get_string()
    var width := _svg_attribute_number(root_tag, "width")
    var height := _svg_attribute_number(root_tag, "height")
    if width <= 0.0 or height <= 0.0:
        var quotes := "[" + String.chr(34) + String.chr(39) + "]"
        var view_re := RegEx.new()
        view_re.compile(r'(?i)\\bviewBox\\s*=\\s*' + quotes + r'\\s*[-+0-9.eE]+[\\s,]+[-+0-9.eE]+[\\s,]+([0-9]+(?:\\.[0-9]+)?)[\\s,]+([0-9]+(?:\\.[0-9]+)?)\\s*' + quotes)
        var view_match := view_re.search(root_tag)
        if view_match != null:
            width = float(view_match.get_string(1))
            height = float(view_match.get_string(2))
    if width <= 0.0 or height <= 0.0:
        width = 300.0
        height = 150.0
    if width > 1024.0 or height > 1024.0:
        return _bad("character_dimensions")
    return {"ok": true, "reason": "", "spec": {"svg": svg, "width": width, "height": height}}

static func _channel(key: String, values: Dictionary) -> Dictionary:
    if not values.has(key):
        return {"present": false, "ok": false, "reason": "absent", "spec": {}}
    var raw: String = values[key]
    var result: Dictionary
    if key == "audio":
        result = parse_audio(raw)
    elif key == "anim":
        result = parse_anim(raw)
    elif key == "cine":
        result = parse_cine(raw)
    else:
        result = parse_character(raw)
    result["present"] = true
    return result

static func parse_query(search: String) -> Dictionary:
    var query := search
    if query.begins_with("?"):
        query = query.substr(1)
    var hash_index := query.find("#")
    if hash_index >= 0:
        query = query.substr(0, hash_index)
    var values: Dictionary = {}
    for pair in query.split("&", true):
        if pair.is_empty():
            continue
        var eq := pair.find("=")
        var key := pair if eq < 0 else pair.substr(0, eq)
        var value := "" if eq < 0 else pair.substr(eq + 1)
        key = key.replace("+", " ").uri_decode()
        value = value.replace("+", " ").uri_decode()
        # URLSearchParams.get() returns the first occurrence of a key.
        if not values.has(key):
            values[key] = value
    return {
        "audio": _channel("audio", values),
        "anim": _channel("anim", values),
        "cine": _channel("cine", values),
        "character": _channel("character", values),
    }
`;
