// Headless Godot self-test for the external creative query pipeline. The
// script is generated into the reference project as verify_external.gd and is
// only run through `godot --headless --path <project> --script
// res://verify_external.gd`.
export const GODOT_REFERENCE_EXTERNAL_VERIFY_GD = `extends SceneTree
# Headless self-test for the Godot reference external creative query pipeline.
const EQUERY = preload("res://external_query.gd")
var failures: Array = []

func _init() -> void:
    _run.call_deferred()

func _b64(text: String) -> String:
    return Marshalls.raw_to_base64(text.to_utf8_buffer()).replace("+", "-").replace("/", "_").replace("=", "")

func _enc(value) -> String:
    return _b64(JSON.stringify(value))

func _check(condition: bool, label: String) -> void:
    if not condition:
        failures.append(label)
        print("SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_FAIL " + label)

func _valid_svg() -> String:
    return '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="8" fill="#c96b32"/><circle cx="32" cy="30" r="18" fill="#ffd166"/><circle cx="24" cy="26" r="3" fill="#3b2b1d"/><circle cx="40" cy="26" r="3" fill="#3b2b1d"/></svg>'

func _run() -> void:
    await process_frame
    var audio := {"waveform": "square", "durationMs": 240, "frequencies": [440, 660, 880]}
    var anim := {"clip": "hop", "durationMs": 1000, "keyframes": [{"at": 0, "translateY": 0, "scaleX": 1, "scaleY": 1, "rotate": 0}, {"at": 0.5, "translateY": -6, "scaleX": 1.2, "scaleY": 0.9, "rotate": 10}, {"at": 1, "translateY": 0, "scaleX": 1, "scaleY": 1, "rotate": 0}]}
    var cine := {"scene": "arrival", "panels": [{"title": "Opening", "caption": "A lantern wakes in the meadow.", "durationMs": 200, "shot": 2, "camera": "slow push"}, {"title": "The path", "caption": "The path opens under the fireflies.", "durationMs": 300}]}
    var svg := _valid_svg()

    # ---- pure parser validation (same boundaries as the web reference) ----
    _check(EQUERY.parse_audio(_enc(audio))["ok"], "parser audio accepted")
    _check(EQUERY.parse_anim(_enc(anim))["ok"], "parser anim accepted")
    _check(EQUERY.parse_cine(_enc(cine))["ok"], "parser cine accepted")
    _check(EQUERY.parse_character(_b64(svg))["ok"], "parser character accepted")
    _check(not EQUERY.parse_audio("!!!!")["ok"], "bad base64 rejected")
    _check(not EQUERY.parse_audio(_b64("[1,2,3]"))["ok"], "json array rejected")
    _check(not EQUERY.parse_audio("A".repeat(120001))["ok"], "oversized base64 rejected")
    var long_audio := {"waveform": "sine", "durationMs": 120, "frequencies": [440]}
    long_audio["pad"] = "x".repeat(20001)
    _check(not EQUERY.parse_audio(_enc(long_audio))["ok"], "oversized json rejected")
    _check(not EQUERY.parse_audio(_enc({"waveform": "noise", "durationMs": 240, "frequencies": [440]}))["ok"], "audio waveform rejected")
    _check(not EQUERY.parse_audio(_enc({"waveform": "sine", "durationMs": 79, "frequencies": [440]}))["ok"], "audio duration rejected")
    _check(not EQUERY.parse_audio(_enc({"waveform": "sine", "durationMs": 240, "frequencies": [79]}))["ok"], "audio frequency rejected")
    _check(not EQUERY.parse_audio(_enc({"waveform": "sine", "durationMs": 240, "frequencies": []}))["ok"], "empty audio frequencies rejected")
    _check(not EQUERY.parse_anim(_enc({"clip": "hop", "durationMs": 1000, "keyframes": [{"at": 0}]}))["ok"], "anim single keyframe rejected")
    _check(not EQUERY.parse_anim(_enc({"clip": "hop", "durationMs": 100, "keyframes": [{"at": 0}, {"at": 1}]}))["ok"], "anim duration rejected")
    _check(not EQUERY.parse_anim(_enc({"clip": "hop", "durationMs": 1000, "keyframes": [{"at": 0, "scaleX": "big"}, {"at": 1}]}))["ok"], "anim non-numeric rejected")
    _check(not EQUERY.parse_anim(_enc({"clip": "hop", "durationMs": 1000, "keyframes": [{"at": -0.1}, {"at": 1}]}))["ok"], "anim at range rejected")
    _check(not EQUERY.parse_cine(_enc({"scene": "other", "panels": cine["panels"]}))["ok"], "cine scene rejected")
    _check(not EQUERY.parse_cine(_enc({"scene": "arrival", "panels": []}))["ok"], "cine empty panels rejected")
    _check(not EQUERY.parse_cine(_enc({"scene": "arrival", "panels": [{"title": "t".repeat(161), "caption": "ok", "durationMs": 500}]}))["ok"], "cine title length rejected")
    _check(not EQUERY.parse_cine(_enc({"scene": "arrival", "panels": [{"title": "ok", "caption": "ok", "durationMs": 199}]}))["ok"], "cine duration rejected")
    var sorted_anim = EQUERY.parse_anim(_enc({"clip": "unknown", "durationMs": 1000, "keyframes": [{"at": 0.8, "scaleX": 2}, {"at": 0.2, "scaleX": 1}]}))
    _check(sorted_anim["ok"] and sorted_anim["spec"]["clip"] == "idle" and float(sorted_anim["spec"]["keyframes"][0]["at"]) == 0.2, "anim sorted and clip defaulted")
    _check(not EQUERY.parse_character(_b64("short"))["ok"], "character too short rejected")
    _check(not EQUERY.parse_character(_b64("not an svg but long enough text here"))["ok"], "character non-svg rejected")
    _check(not EQUERY.parse_character(_b64('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script><rect width="64" height="64" fill="#c96b32"/></svg>'))["ok"], "character script rejected")
    _check(not EQUERY.parse_character(_b64('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" onload="alert(1)"><rect width="64" height="64" fill="#c96b32"/></svg>'))["ok"], "character event handler rejected")
    _check(not EQUERY.parse_character(_b64('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><a href="https://evil.example/x"><rect width="64" height="64" fill="#c96b32"/></a></svg>'))["ok"], "character href rejected")
    _check(not EQUERY.parse_character(_b64('<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="64"><rect width="2048" height="64" fill="#c96b32"/></svg>'))["ok"], "character huge dimensions rejected")
    var viewbox_svg := '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="20" fill="#ffd166"/></svg>'
    var vb = EQUERY.parse_character(_b64(viewbox_svg))
    _check(vb["ok"] and float(vb["spec"]["width"]) == 48.0 and float(vb["spec"]["height"]) == 48.0, "character viewBox dimensions")

    # ---- query parsing details ----
    _check(EQUERY.parse_query("?audio=" + _enc(audio) + "&audio=" + _b64("not base64"))["audio"]["ok"], "first duplicate query value wins")
    _check(EQUERY.parse_query("?%61udio=" + _enc(audio))["audio"]["ok"], "percent-encoded query key")
    _check(EQUERY.parse_query("?audio=" + _enc(audio) + "#frag")["audio"]["ok"], "query fragment ignored")
    var parsed_empty: Dictionary = EQUERY.parse_query("")
    _check(not parsed_empty["audio"]["present"] and not parsed_empty["cine"]["present"], "empty query has no payloads")

    # ---- scene integration ----
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    scene.save_enabled = false
    scene._fresh_run(false)
    var query := "?audio=" + _enc(audio) + "&anim=" + _enc(anim) + "&cine=" + _enc(cine) + "&character=" + _b64(svg)
    var status: Dictionary = scene.load_external_query(query)
    _check(status["audio"] == "accepted" and status["anim"] == "accepted" and status["cine"] == "accepted" and status["character"] == "loaded", "all channels accepted/loaded " + str(status))
    _check(scene.has_external_audio and scene.has_external_animation and scene.has_external_cinematic and scene.has_external_character, "state flags set")
    _check(scene.external_character_loaded and scene.external_character_texture != null, "character texture loaded")
    scene.queue_redraw()
    await process_frame
    await process_frame
    _check(scene.draw_count > 0, "draw path ran with external assets")

    var before_sound: int = scene.sound_events
    scene._cue_collect(0)
    _check(scene.external_audio_plays == 1, "external audio played once")
    _check(scene.sound_events == before_sound + 1, "external audio replaces default two-tone cue")
    scene.muted = true
    scene._cue_collect(1)
    _check(scene.external_audio_plays == 1 and scene.sound_events == before_sound + 1, "muted external cue is silent")
    scene.muted = false

    scene.animation_time = 0.0
    var tr0: Dictionary = scene._animation_transform()
    _check(abs(float(tr0["scaleX"]) - 1.0) < 0.0001 and abs(float(tr0["translateY"])) < 0.0001, "animation start frame")
    scene.animation_time = 0.25
    var tr1: Dictionary = scene._animation_transform()
    _check(abs(float(tr1["translateY"]) + 3.0) < 0.0001 and abs(float(tr1["scaleX"]) - 1.1) < 0.0001 and abs(float(tr1["scaleY"]) - 0.95) < 0.0001 and abs(float(tr1["rotate"]) - 5.0) < 0.0001, "animation interpolation " + str(tr1))
    scene.animation_time = 0.5
    var tr2: Dictionary = scene._animation_transform()
    _check(abs(float(tr2["translateY"]) + 6.0) < 0.0001 and abs(float(tr2["rotate"]) - 10.0) < 0.0001, "animation midpoint")

    _check(scene.cinematic_active and scene.cinematic_panel == 0, "cinematic starts on first panel")
    scene.animation_time = 0.0
    scene._process(0.25)
    _check(scene.cinematic_active and scene.cinematic_panel == 1, "cinematic advances by panel duration")
    scene._process(0.30)
    _check((not scene.cinematic_active) and scene.cinematic_finished, "cinematic finishes")

    var trace: Dictionary = scene._trace_state()
    _check(trace["hasAudioCue"] == true and trace["audioCueFrames"] == 3 and trace["animationClip"] == "hop" and trace["animationFrames"] == 3 and trace["cinematicShots"] == 2 and trace["cinematicScene"] == "arrival" and trace["hasCharacter"] == true and trace["characterLoaded"] == true, "trace exposes accepted external assets")
    _check(trace["externalAudioPlays"] == 1 and trace["soundEvents"] == before_sound + 1, "trace exposes external audio play count")

    # ---- invalid payloads fall back cleanly ----
    var invalid_query := "?audio=" + _enc({"waveform": "noise", "durationMs": 240, "frequencies": [440]}) + "&anim=" + _enc({"clip": "hop", "durationMs": 1000, "keyframes": [{"at": 0}]}) + "&cine=" + _enc({"scene": "arrival", "panels": []}) + "&character=" + _b64('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script><rect width="64" height="64" fill="#c96b32"/></svg>')
    var rejected: Dictionary = scene.load_external_query(invalid_query)
    _check(rejected["audio"] == "rejected" and rejected["anim"] == "rejected" and rejected["cine"] == "rejected" and rejected["character"] == "rejected", "invalid payloads rejected " + str(rejected))
    _check(not scene.has_external_audio and not scene.has_external_animation and not scene.has_external_cinematic and not scene.has_external_character and not scene.cinematic_active and scene.external_character_texture == null, "invalid payloads clear prior external state")
    var fallback_before: int = scene.sound_events
    scene._cue_collect(0)
    _check(scene.sound_events == fallback_before + 2 and scene.external_audio_plays == 1, "invalid audio falls back to default tones")
    scene.animation_time = 0.25
    var identity: Dictionary = scene._animation_transform()
    _check(abs(float(identity["scaleX"]) - 1.0) < 0.0001 and abs(float(identity["translateY"])) < 0.0001, "missing animation is identity")
    scene.queue_redraw()
    await process_frame
    await process_frame

    var absent: Dictionary = scene.load_external_query("")
    _check(absent["audio"] == "absent" and absent["anim"] == "absent" and absent["cine"] == "absent" and absent["character"] == "absent", "empty query all absent")
    scene.queue_free()
    await process_frame
    print("SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_DONE failures=%d" % failures.size())
    quit(0 if failures.is_empty() else 1)
`;
