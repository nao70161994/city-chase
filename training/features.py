"""Build model inputs from the raw JSONL records or a replayed observation."""

import math

from .engine import DEFAULT, MODES, PHASES, TICKETS, round_limit


def raw_record(view, side):
    fugitive = view["fugitive"]
    log = fugitive["log"]
    detectives = view["detectives"]
    return {
        "s": "f" if side == "fugitive" else "d",
        "r": view["round"],
        "p": PHASES[view["phase"]],
        "fp": -1 if fugitive["pos"] is None else fugitive["pos"],
        "ft": [fugitive["tickets"][mode] for mode in TICKETS],
        "n": len(log),
        "lr": next((e["to"] for e in reversed(log) if e["revealed"]), -1),
        "dp": [d["pos"] for d in detectives],
        "dt": [[d["tickets"][mode] for mode in MODES] for d in detectives],
        "mv": [int(d["movedThisRound"]) for d in detectives],
        "b": view["belief"],
    }


def _unit(value):
    return min(1, max(0, value))


def _round4(value):
    return math.floor(value * 10000 + 0.5) / 10000


def features(board, record, config=DEFAULT):
    positions = record["dp"]
    moved = record["mv"]
    tickets = record["dt"]
    occupied = set(positions)
    waiting = {pos for pos, acted in zip(positions, moved) if not acted}
    belief = set(record["b"])
    is_fugitive = record["s"] == "f"
    reach = [0] * board.size
    for pos, hand in zip(positions, tickets):
        targets = {to for mode, count in zip(MODES, hand) if count > 0 for to in board.adj[mode][pos]}
        for to in targets:
            reach[to] += 1

    x = []
    for i in range(board.size):
        nearest = min((board.dist[pos][i] for pos in positions), default=99)
        degrees = [_unit(len(board.adj[mode][i]) / cap) for mode, cap in zip(MODES, (8, 6, 4))]
        x.append([_round4(v) for v in (
            i in board.bus, i in board.metro, *degrees, i in occupied, i in waiting, i in belief,
            is_fugitive and i == record["fp"], i == record["lr"], _unit(nearest / 8), _unit(reach[i] / 3),
        )])

    moves = record["n"]
    next_reveal = next((move for move in config["revealMoves"] if move > moves), None)
    fugitive_tickets = [_unit(count / cap) for count, cap in zip(record["ft"], (10, 10, 10, 5, 2))]
    detective_tickets = [_unit(sum(hand[i] for hand in tickets) / cap) for i, cap in enumerate((50, 40, 20))]
    g = [
        record["r"] / round_limit(config), record["p"] == PHASES["fugitiveSecond"], is_fugitive,
        1 if next_reveal is None else _unit((next_reveal - moves) / 6),
        *fugitive_tickets, len(belief) / board.size, *detective_tickets, sum(not acted for acted in moved) / len(moved),
    ]
    return {"x": x, "g": [_round4(v) for v in g]}
