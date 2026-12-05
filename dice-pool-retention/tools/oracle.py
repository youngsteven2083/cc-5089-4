#!/usr/bin/env python3
"""独立参考预言机（与 src/core 的 JS 实现互不共享代码）。

用法: python3 -I tools/oracle.py <input.json> <expected.json>

它按书面规范重新实现 32 位 LCG 与参考脚本语义，输出锁骰格预期值，
供 test/assertions.mjs 与 JS 引擎的实际输出逐字段核对。
"""
import json
import sys

MUL = 1664525
INC = 1013904223
MOD = 1 << 32
MASK = MOD - 1
DICE = 5


def draw_face(state_holder):
    state_holder["state"] = (state_holder["state"] * MUL + INC) & MASK
    state_holder["draws"] += 1
    state = state_holder["state"]
    return 1 + (state * 6) // MOD, state


def slot_id(i):
    return f"d{i}"


def simulate(inp):
    seed = int(inp["seed"]) & MASK
    holder = {"state": seed, "draws": 0}
    players = {p["id"]: p for p in inp.get("players", [])}
    default_player = inp.get("initialPlayerId", "P1")

    dice = [None] * DICE
    opening_faces = None
    opening_states = []
    locks = [False] * DICE
    provenance = [None] * DICE
    seq = 0
    action_trace = []

    for action in inp.get("script", []):
        op = action.get("op", "")
        if op == "openRoll":
            seq += 1
            faces = []
            for _ in range(inp.get("diceCount", DICE)):
                face, raw_state = draw_face(holder)
                faces.append(face)
                opening_states.append(raw_state)
            dice = faces[:]
            opening_faces = faces[:]
            action_trace.append({"seq": seq, "op": op, "faces": faces[:]})
        elif op == "lock":
            seq += 1
            idx = int(action["slot"])
            player_id = action.get("player", default_player)
            locks[idx] = True
            provenance[idx] = {"playerId": player_id, "lockedSeq": seq}
            action_trace.append({"seq": seq, "op": op, "slot": idx, "player": player_id})
        elif op == "unlock":
            seq += 1
            idx = int(action["slot"])
            locks[idx] = False
            provenance[idx] = None
            action_trace.append({"seq": seq, "op": op, "slot": idx})
        elif op == "toggleLock":
            seq += 1
            idx = int(action["slot"])
            locks[idx] = not locks[idx]
            provenance[idx] = (
                {"playerId": action.get("player", default_player), "lockedSeq": seq}
                if locks[idx] else None
            )
            action_trace.append({"seq": seq, "op": op, "slot": idx, "locked": locks[idx]})
        elif op == "reroll":
            seq += 1
            unlocked = [i for i in range(inp.get("diceCount", DICE)) if not locks[i]]
            moved = []
            for i in unlocked:
                before = dice[i]
                after, _ = draw_face(holder)
                dice[i] = after
                moved.append({"slotId": slot_id(i), "index": i, "from": before, "to": after})
            action_trace.append({"seq": seq, "op": op, "moved": moved, "noop": len(unlocked) == 0})
        elif op in ("readLockedCells", "read-locked-cells"):
            action_trace.append({"seq": seq, "op": op, "readOnly": True})
        else:
            action_trace.append({"seq": seq, "op": op, "ignored": True})

    locked_cells = []
    for i in range(inp.get("diceCount", DICE)):
        if not locks[i]:
            continue
        meta = provenance[i] or {"playerId": default_player, "lockedSeq": None}
        player = players.get(meta["playerId"], {"id": meta["playerId"], "name": meta["playerId"], "color": "#94a3b8"})
        locked_seq = meta["lockedSeq"]
        locked_cells.append({
            "slotId": slot_id(i),
            "index": i,
            "lockIdentity": slot_id(i),
            "face": dice[i],
            "ownerPlayerId": player["id"],
            "ownerName": player.get("name", player["id"]),
            "ownerColor": player.get("color", "#94a3b8"),
            "lockedSeq": locked_seq,
            "publicTick": locked_seq,
            "publicAt": f"T+{locked_seq:04d}" if locked_seq is not None else None,
        })

    rerolled_positions = []
    value_changed = []
    stable_slots = []
    for i in range(inp.get("diceCount", DICE)):
        if opening_faces is None:
            continue
        if locks[i]:
            stable_slots.append({"slotId": slot_id(i), "index": i, "openingFace": opening_faces[i], "finalFace": dice[i]})
        else:
            rerolled_positions.append({"slotId": slot_id(i), "index": i, "from": opening_faces[i], "to": dice[i]})
            if opening_faces[i] != dice[i]:
                value_changed.append({"slotId": slot_id(i), "index": i, "from": opening_faces[i], "to": dice[i]})

    return {
        "generator": "tools/oracle.py independent LCG oracle (stdlib only)",
        "inputTitle": inp.get("title"),
        "seed": seed,
        "rngSpec": {
            "algorithm": "32-bit LCG",
            "mul": MUL,
            "inc": INC,
            "mod": MOD,
            "faceRule": "1 + floor(state * 6 / 2^32)",
            "drawOrder": "ascending slot index, locked slots draw nothing",
        },
        "opening": {"states": opening_states, "faces": opening_faces},
        "actionTrace": action_trace,
        "openingFaces": opening_faces,
        "finalFaces": dice,
        "lockedCells": locked_cells,
        "rerolledPositions": rerolled_positions,
        "valueChangedSlots": value_changed,
        "stableLockedSlots": stable_slots,
        "rngAfter": {"state": holder["state"], "draws": holder["draws"]},
    }


def main(argv):
    if len(argv) != 3:
        print("usage: oracle.py <input.json> <expected.json>", file=sys.stderr)
        return 2
    in_path, out_path = argv[1], argv[2]
    with open(in_path, "r", encoding="utf-8") as f:
        inp = json.load(f)
    expected = simulate(inp)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(expected, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"oracle: {in_path} -> {out_path}")
    print(f"  seed={expected['seed']} opening={expected['openingFaces']} final={expected['finalFaces']}")
    print(f"  lockedCells={json.dumps(expected['lockedCells'], ensure_ascii=False)}")
    print(f"  rngAfter={expected['rngAfter']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
