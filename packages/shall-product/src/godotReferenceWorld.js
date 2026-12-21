// Generated GDScript for the Godot reference project's `world=` query override.
// Validation mirrors game/reference/src/game.js externalWorldFromQuery() so a
// valid generated world replaces the active LEVELS list with exactly one
// level, while the built-in three-level reference list stays intact for every
// absent/invalid world query. Query content is decoded and type-checked only;
// nothing from a query is ever evaluated as code.
//
// Differences from the web reference are safety limits only:
//   - raw base64url <= 120000 chars, decoded JSON text <= 20000 chars
//   - canonical base64 re-encode + strict UTF-8 round-trip (shared with the
//     existing external query validator)
//   - all JSON arrays/objects are traversed with explicit type checks, and
//     numeric fields must be finite int/float values (web: Number.isFinite)
export const GODOT_REFERENCE_WORLD_LIMITS = Object.freeze({
  worldWidth: 640,
  worldHeight: 360,
  maxWalls: 80,
  maxFireflies: 40,
  startMargin: 20,
  shadowSpeed: 36,
});

export const GODOT_REFERENCE_WORLD_GD = `extends RefCounted
# Safe generated-world validator mirrored from game/reference/src/game.js
# externalWorldFromQuery(). Query content is decoded and type-checked only.

const EQ = preload("res://external_query.gd")
const WORLD_WIDTH = 640.0
const WORLD_HEIGHT = 360.0
const MAX_WALLS = 80
const MAX_FIREFLIES = 40

static func _bad(reason: String) -> Dictionary:
    return {"present": true, "ok": false, "reason": reason, "spec": {}}

static func _finite(value) -> bool:
    return (typeof(value) == TYPE_INT or typeof(value) == TYPE_FLOAT) and is_finite(float(value))

static func _has_numbers(value, keys: Array) -> bool:
    if typeof(value) != TYPE_DICTIONARY:
        return false
    for key in keys:
        if not value.has(key) or not _finite(value[key]):
            return false
    return true

static func _in_box(x: float, y: float, margin: float) -> bool:
    return x >= margin and x <= WORLD_WIDTH - margin and y >= margin and y <= WORLD_HEIGHT - margin

# JS truthiness for the optional shadow flag: 0 / false / "" / null are
# falsy, while {} and [] are truthy (they produce the default shadow).
static func _js_truthy(value) -> bool:
    match typeof(value):
        TYPE_NIL:
            return false
        TYPE_BOOL:
            return bool(value)
        TYPE_INT, TYPE_FLOAT:
            return float(value) != 0.0 and not is_nan(float(value))
        TYPE_STRING:
            return str(value).length() > 0
        _:
            return true

# Mirrors Number(seed) || 42 closely enough for the generated-world seed.
static func _seed_value(value) -> float:
    match typeof(value):
        TYPE_INT, TYPE_FLOAT:
            var number := float(value)
            if number == 0.0 or is_nan(number) or not is_finite(number):
                return 42.0
            return number
        TYPE_BOOL:
            return 1.0 if bool(value) else 42.0
        TYPE_STRING:
            var text := str(value).strip_edges()
            if text.is_valid_float():
                var parsed := float(text)
                if parsed != 0.0 and is_finite(parsed):
                    return parsed
            return 42.0
        _:
            return 42.0

static func parse_world(raw: String) -> Dictionary:
    var decoded: Dictionary = EQ.decode_base64url(raw)
    if not decoded.get("ok", false):
        return _bad(str(decoded.get("reason", "invalid_base64")))
    var text: String = str(decoded["text"])
    if text.length() > int(EQ.MAX_JSON_TEXT):
        return _bad("json_too_long")
    var parsed = JSON.parse_string(text)
    if typeof(parsed) != TYPE_DICTIONARY:
        return _bad("not_json_object")
    var spec: Dictionary = parsed
    var start = spec.get("start", null)
    var exit = spec.get("exit", null)
    if not _has_numbers(start, ["x", "y"]) or not _has_numbers(exit, ["x", "y", "w", "h"]):
        return _bad("world_bounds")
    var walls: Array = []
    if typeof(spec.get("walls", null)) == TYPE_ARRAY:
        for w in spec["walls"]:
            if walls.size() >= MAX_WALLS:
                break
            if typeof(w) != TYPE_ARRAY or w.size() != 4:
                continue
            var valid := true
            for value in w:
                if not _finite(value):
                    valid = false
                    break
            if valid:
                walls.append([float(w[0]), float(w[1]), float(w[2]), float(w[3])])
    var fireflies: Array = []
    if typeof(spec.get("fireflies", null)) == TYPE_ARRAY:
        for f in spec["fireflies"]:
            if fireflies.size() >= MAX_FIREFLIES:
                break
            if typeof(f) != TYPE_ARRAY or f.size() != 2:
                continue
            if not _finite(f[0]) or not _finite(f[1]):
                continue
            fireflies.append([float(f[0]), float(f[1])])
    var sx := float(start["x"])
    var sy := float(start["y"])
    var ex := float(exit["x"])
    var ey := float(exit["y"])
    if fireflies.is_empty():
        return _bad("world_no_fireflies")
    if not _in_box(sx, sy, 20.0):
        return _bad("world_start_outside")
    if not _in_box(ex, ey, 0.0):
        return _bad("world_exit_outside")
    for w in walls:
        if float(w[2]) <= 0.0 or float(w[3]) <= 0.0 or float(w[2]) > WORLD_WIDTH or float(w[3]) > WORLD_HEIGHT:
            return _bad("world_wall_size")
    var shadow = null
    if _js_truthy(spec.get("shadow", null)):
        shadow = {"x": clampf(sx + 40.0, 30.0, 610.0), "y": clampf(sy - 40.0, 70.0, 330.0), "speed": 36.0}
    var world := {
        "id": "generated",
        "title_en": "Generated World",
        "title_ar": "عالم مولد",
        "seed": _seed_value(spec.get("seed", null)),
        "start": {"x": sx, "y": sy},
        "exit": {"x": ex, "y": ey, "w": float(exit["w"]), "h": float(exit["h"])},
        "walls": walls,
        "fireflies": fireflies,
        "shadow": shadow,
    }
    return {"present": true, "ok": true, "reason": "", "spec": world}

# Mirrors URLSearchParams.get("world"): strip ?, stop at #, percent-decode
# keys and values, + becomes a space, and the first duplicate wins.
static func _world_param(search: String) -> Dictionary:
    var query := search
    if query.begins_with("?"):
        query = query.substr(1)
    var hash_index := query.find("#")
    if hash_index >= 0:
        query = query.substr(0, hash_index)
    for pair in query.split("&", true):
        if pair.is_empty():
            continue
        var eq := pair.find("=")
        var key := pair if eq < 0 else pair.substr(0, eq)
        var value := "" if eq < 0 else pair.substr(eq + 1)
        key = key.replace("+", " ").uri_decode()
        if key != "world":
            continue
        return {"present": true, "value": value.replace("+", " ").uri_decode()}
    return {"present": false, "value": ""}

static func world_from_query(search: String) -> Dictionary:
    var found := _world_param(search)
    if not found.get("present", false) or str(found.get("value", "")) == "":
        # web: const raw = new URLSearchParams(location.search).get("world"); if (!raw) return null;
        return {"present": false, "ok": false, "reason": "absent", "spec": {}}
    return parse_world(str(found["value"]))
`;

export const GODOT_REFERENCE_WORLD_VERIFY_GD = `extends SceneTree
# Headless self-test for the generated-world (world=) query override parity.
const WQUERY = preload("res://world_query.gd")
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
        print("SHALL_GODOT_REFERENCE_WORLD_SELFTEST_FAIL " + label)

func _world(overrides: Dictionary = {}) -> Dictionary:
    var world = {"seed": 17, "start": {"x": 100, "y": 200}, "exit": {"x": 520, "y": 140, "w": 62, "h": 64}, "walls": [[300, 80, 24, 120], [300, 240, 24, 100]], "fireflies": [[160, 160], [260, 240], [470, 200]], "shadow": true}
    for key in overrides.keys():
        if overrides[key] == null:
            world.erase(key)
        else:
            world[key] = overrides[key]
    return world

func _run() -> void:
    await process_frame
    # ---- pure parser validation (same boundaries as web externalWorldFromQuery) ----
    var parsed: Dictionary = WQUERY.parse_world(_enc(_world()))
    _check(parsed["ok"], "valid world accepted " + str(parsed))
    var spec: Dictionary = parsed.get("spec", {})
    _check(str(spec.get("id", "")) == "generated" and str(spec.get("title_en", "")) == "Generated World" and str(spec.get("title_ar", "")) == "عالم مولد", "generated world title/id")
    _check(float(spec.get("seed", 0.0)) == 17.0 and spec.get("walls", []).size() == 2 and spec.get("fireflies", []).size() == 3, "generated world seed/walls/fireflies")
    var shadow: Dictionary = spec.get("shadow", {})
    _check(float(shadow.get("x", 0.0)) == 140.0 and float(shadow.get("y", 0.0)) == 160.0 and float(shadow.get("speed", 0.0)) == 36.0, "generated shadow clamp and speed " + str(shadow))
    _check(WQUERY.parse_world(_enc(_world({"seed": 0})))["spec"]["seed"] == 42.0, "zero seed defaults to 42")
    _check(WQUERY.parse_world(_enc(_world({"seed": "13"})))["spec"]["seed"] == 13.0, "numeric seed string accepted")
    _check(WQUERY.parse_world(_enc(_world({"seed": null})))["spec"]["seed"] == 42.0, "missing seed defaults to 42")
    var no_shadow: Dictionary = WQUERY.parse_world(_enc(_world({"shadow": false})))
    _check(no_shadow["ok"] and no_shadow["spec"]["shadow"] == null, "shadow false disables shadow")
    var zero_shadow: Dictionary = WQUERY.parse_world(_enc(_world({"shadow": 0})))
    _check(zero_shadow["ok"] and zero_shadow["spec"]["shadow"] == null, "shadow 0 disables shadow")
    var empty_obj_shadow: Dictionary = WQUERY.parse_world(_enc(_world({"shadow": {}})))
    _check(empty_obj_shadow["ok"] and empty_obj_shadow["spec"]["shadow"] != null, "shadow object is truthy like web JS")
    var clamped: Dictionary = WQUERY.parse_world(_enc(_world({"start": {"x": 20, "y": 340}})))
    _check(clamped["ok"] and float(clamped["spec"]["shadow"]["x"]) == 60.0 and float(clamped["spec"]["shadow"]["y"]) == 300.0, "shadow clamps at low edge " + str(clamped.get("spec", {}).get("shadow", null)))
    var clamped_high: Dictionary = WQUERY.parse_world(_enc(_world({"start": {"x": 620, "y": 20}})))
    _check(clamped_high["ok"] and float(clamped_high["spec"]["shadow"]["x"]) == 610.0 and float(clamped_high["spec"]["shadow"]["y"]) == 70.0, "shadow clamps at high edge")

    # validation failures mirror the web reference
    _check(WQUERY.parse_world(_enc(_world({"fireflies": []})))["reason"] == "world_no_fireflies", "empty fireflies rejected")
    _check(str(WQUERY.parse_world(_enc(_world({"fireflies": "nope"})))["reason"]) == "world_no_fireflies", "non-array fireflies rejected")
    _check(WQUERY.parse_world(_enc(_world({"fireflies": [[1, 2, 3], ["x", 2], [] ]})))["reason"] == "world_no_fireflies", "invalid firefly shapes filtered out")
    var filtered: Dictionary = WQUERY.parse_world(_enc(_world({"fireflies": [[1, 2, 3], [150, 150], ["x", 2]]})))
    _check(filtered["ok"] and filtered["spec"]["fireflies"].size() == 1, "valid fireflies survive filtering")
    var capped: Dictionary = WQUERY.parse_world(_enc(_world({"fireflies": _many_fireflies(60), "walls": _many_walls(100)})))
    _check(capped["ok"] and capped["spec"]["fireflies"].size() == 40 and capped["spec"]["walls"].size() == 80, "firefly and wall caps applied")
    var filtered_walls: Dictionary = WQUERY.parse_world(_enc(_world({"walls": [[1, 2, 3], [300, 80, 24, 120], ["x", 1, 2, 3]]})))
    _check(filtered_walls["ok"] and filtered_walls["spec"]["walls"].size() == 1, "invalid wall shapes filtered out")
    _check(WQUERY.parse_world(_enc(_world({"walls": [[300, 80, 0, 120]]})))["reason"] == "world_wall_size", "zero-width wall rejected")
    _check(WQUERY.parse_world(_enc(_world({"walls": [[300, 80, -4, 120]]})))["reason"] == "world_wall_size", "negative-width wall rejected")
    _check(WQUERY.parse_world(_enc(_world({"walls": [[300, 80, 641, 120]]})))["reason"] == "world_wall_size", "oversize wall width rejected")
    _check(WQUERY.parse_world(_enc(_world({"walls": [[300, 80, 24, 361]]})))["reason"] == "world_wall_size", "oversize wall height rejected")
    _check(WQUERY.parse_world(_enc(_world({"start": {"x": 19, "y": 200}})))["reason"] == "world_start_outside", "start left of margin rejected")
    _check(WQUERY.parse_world(_enc(_world({"start": {"x": 621, "y": 200}})))["reason"] == "world_start_outside", "start right of margin rejected")
    _check(WQUERY.parse_world(_enc(_world({"start": {"x": 100, "y": 19}})))["reason"] == "world_start_outside", "start above margin rejected")
    _check(WQUERY.parse_world(_enc(_world({"start": {"x": 100, "y": 341}})))["reason"] == "world_start_outside", "start below margin rejected")
    _check(WQUERY.parse_world(_enc(_world({"exit": {"x": -1, "y": 100, "w": 62, "h": 64}})))["reason"] == "world_exit_outside", "exit outside left rejected")
    _check(WQUERY.parse_world(_enc(_world({"exit": {"x": 641, "y": 100, "w": 62, "h": 64}})))["reason"] == "world_exit_outside", "exit outside right rejected")
    _check(WQUERY.parse_world(_enc(_world({"exit": {"x": 500, "y": 361, "w": 62, "h": 64}})))["reason"] == "world_exit_outside", "exit below world rejected")
    _check(WQUERY.parse_world(_enc(_world({"start": {"x": "100", "y": 200}})))["reason"] == "world_bounds", "string start coordinate rejected")
    _check(WQUERY.parse_world(_enc(_world({"exit": {"x": 520, "y": 140, "w": "62", "h": 64}})))["reason"] == "world_bounds", "string exit width rejected")
    _check(WQUERY.parse_world(_enc([1, 2, 3]))["reason"] == "not_json_object", "json array rejected")
    _check(WQUERY.parse_world("!!!!")["reason"] == "invalid_base64_chars", "bad base64 rejected")
    _check(WQUERY.parse_world("A".repeat(120001))["reason"] == "base64_too_long", "oversize base64 rejected")
    var huge := _world({"padding": "x".repeat(20001)})
    _check(WQUERY.parse_world(_enc(huge))["reason"] == "json_too_long", "oversize world json rejected")
    var boundary: Dictionary = WQUERY.parse_world(_enc(_world({"start": {"x": 20, "y": 20}, "exit": {"x": 0, "y": 0, "w": 62, "h": 64}, "walls": []})))
    _check(boundary["ok"], "boundary box edges accepted")

    # query parameter extraction mirrors URLSearchParams.get("world")
    var good := _enc(_world())
    _check(WQUERY.world_from_query("?world=" + good)["ok"], "world query accepted")
    _check(WQUERY.world_from_query("world=" + good)["ok"], "leading question mark optional")
    _check(WQUERY.world_from_query("?world=" + good + "&world=!!!!")["ok"], "first duplicate world wins")
    _check(not WQUERY.world_from_query("?" + good)["present"], "keyless value is not the world param")
    _check(WQUERY.world_from_query("?%77orld=" + good)["ok"], "percent-encoded world key accepted")
    _check(WQUERY.world_from_query("?world=" + good + "#frag")["ok"], "world query fragment ignored")
    _check(not WQUERY.world_from_query("?audio=abc")["present"], "absent world reports present=false")
    _check(not WQUERY.world_from_query("?world=")["present"], "empty world value treated as absent like web")
    _check(WQUERY.world_from_query("?world=!!!!")["reason"] == "invalid_base64_chars", "invalid world query rejected")
    var std_b64 := Marshalls.raw_to_base64(JSON.stringify(_world()).to_utf8_buffer())
    _check(WQUERY.world_from_query("?world=" + std_b64.uri_encode())["ok"], "percent-encoded standard base64 accepted")

    # ---- scene integration: override one generated world, keep defaults ----
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    scene.save_enabled = false
    scene._fresh_run(false)
    _check(scene.LEVELS.size() == 3 and scene.default_levels.size() == 3 and scene.world_status == "absent", "default three-level game before override")
    var status: Dictionary = scene.load_external_query("?world=" + good)
    _check(status.has("audio") and status["audio"] == "absent", "world query leaves external channel status shape intact")
    _check(scene.world_status == "loaded" and scene.world_reason == "", "scene reports loaded world")
    _check(scene.LEVELS.size() == 1 and str(scene.LEVELS[0]["id"]) == "generated" and scene.default_levels.size() == 3, "override installs one generated world and preserves default LEVELS")
    _check(scene.level_index == 0 and scene.player.distance_to(Vector2(100, 200)) < 0.01 and scene.collected.is_empty() and scene.completed.is_empty(), "override resets the run to the generated start")
    _check(scene.has_shadow and scene.shadow_pos.distance_to(Vector2(140, 160)) < 0.01, "generated world applies its shadow")
    var trace: Dictionary = scene._trace_state()
    _check(trace["world"] == "loaded" and trace["worldReason"] == null and trace["levelCount"] == 1 and trace["levelId"] == "generated", "trace exposes world state")
    _check(trace["levelSeed"] == 17.0 and trace["hasShadow"] == true and float(trace["shadowX"]) == 140.0 and float(trace["shadowY"]) == 160.0, "trace exposes generated seed and shadow position " + str(trace.get("shadowX")))
    _check(trace.has("elapsed") and trace.has("elapsedMs") and float(trace["elapsedMs"]) == 0.0, "trace exposes elapsed")
    scene._process(0.25)
    var after_step: Dictionary = scene._trace_state()
    _check(float(after_step["elapsed"]) > 0.0 and float(after_step["elapsedMs"]) >= 240.0, "elapsed advances in trace")
    _check(after_step.has("x") and after_step.has("y") and after_step.has("collected") and after_step.has("remaining") and after_step.has("done"), "existing trace keys preserved")

    # completing the single generated level completes the whole run
    scene.has_shadow = false
    for i in range(scene._fireflies().size()):
        scene.player = scene._fireflies()[i]
        scene._process(0.016)
    scene.player = scene._exit_rect().get_center()
    scene._process(0.016)
    _check(scene.run_complete and scene.status == "all_complete" and scene.completed.size() == 1, "single generated level completes the run " + str(scene.status))
    var done_trace: Dictionary = scene._trace_state()
    _check(done_trace["done"] == true and done_trace["levelCount"] == 1 and done_trace["completed"] == 1, "trace reports generated run complete")
    scene._next_level()
    _check(scene.status == "playing" and scene.level_index == 0 and scene.LEVELS.size() == 1 and scene.collected.is_empty(), "N replays the single generated world")

    # invalid world: rejected, falls back to the default three levels
    var invalid: Dictionary = scene.load_external_query("?world=" + _enc(_world({"start": {"x": 5, "y": 200}})))
    _check(invalid["audio"] == "absent", "invalid world leaves channel shape intact")
    _check(scene.world_status == "rejected" and scene.world_reason == "world_start_outside", "invalid world records rejection reason")
    _check(scene.LEVELS.size() == 3 and str(scene.LEVELS[0]["id"]) == "meadow" and scene.level_index == 0, "invalid world keeps the default three levels")
    var rejected_trace: Dictionary = scene._trace_state()
    _check(rejected_trace["world"] == "rejected" and rejected_trace["worldReason"] == "world_start_outside" and rejected_trace["levelCount"] == 3, "trace exposes rejected world reason")
    var bad_b64: Dictionary = scene.load_external_query("?world=!!!!")
    _check(scene.world_status == "rejected" and scene.world_reason == "invalid_base64_chars" and scene.LEVELS.size() == 3 and bad_b64["audio"] == "absent", "malformed world base64 rejected safely")

    # world + external creative channels coexist; clearing restores defaults
    var audio := {"waveform": "square", "durationMs": 240, "frequencies": [440, 660]}
    var combined: Dictionary = scene.load_external_query("?world=" + good + "&audio=" + _enc(audio))
    _check(combined["audio"] == "accepted" and scene.has_external_audio and scene.world_status == "loaded" and scene.LEVELS.size() == 1, "world override coexists with external channels")
    scene.load_external_query("")
    _check(scene.world_status == "absent" and scene.LEVELS.size() == 3 and str(scene.LEVELS[2]["id"]) == "grove" and scene.level_index == 0, "empty query restores default three levels")
    var final_trace: Dictionary = scene._trace_state()
    _check(final_trace["world"] == "absent" and final_trace["levelCount"] == 3 and final_trace["levelSeed"] == 11.0 and final_trace["hasShadow"] == false and final_trace["shadowX"] == null, "absent world trace restores default values")

    scene.queue_free()
    await process_frame
    print("SHALL_GODOT_REFERENCE_WORLD_SELFTEST_DONE failures=%d" % failures.size())
    quit(0 if failures.is_empty() else 1)

func _many_fireflies(count: int) -> Array:
    var out: Array = []
    for i in range(count):
        out.append([40.0 + float(i % 20) * 25.0, 70.0 + float(i / 20) * 50.0])
    return out

func _many_walls(count: int) -> Array:
    var out: Array = []
    for i in range(count):
        out.append([40.0 + float(i % 20) * 25.0, 70.0 + float(i / 20) * 50.0, 10.0, 10.0])
    return out
`;
