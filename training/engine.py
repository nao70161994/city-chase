"""Python implementation of the game rules for training and parity checks."""

from collections import deque
from copy import deepcopy

MODES = ("taxi", "bus", "metro")
TICKETS = (*MODES, "black", "double")
PHASES = {"fugitive": 0, "fugitiveSecond": 1, "detectives": 2, "over": 3}
DEFAULT = {
    "detectives": 5,
    "detectiveTickets": dict(zip(MODES, (10, 8, 4))),
    "fugitiveTickets": dict(zip(MODES, (4, 3, 3))),
    "blackTickets": 5,
    "doubleMoves": 2,
    "revealMoves": (3, 8, 13, 18, 24),
    "minStartDistance": 3,
    "maxRounds": None,
}
MASK = 0xFFFFFFFF


def round_limit(config):
    limit = config["maxRounds"]
    return sum(config["detectiveTickets"][mode] for mode in MODES) if limit is None else limit


class Board:
    def __init__(self, game_map):
        self.size = len(game_map["nodes"])
        self.starts = game_map["starts"]
        self.bus = set(game_map["busStops"])
        self.metro = set(game_map["metroStops"])
        self.adj = {mode: [[] for _ in range(self.size)] for mode in MODES}
        for edge in game_map["edges"]:
            a, b, mode = edge["a"], edge["b"], edge["mode"]
            self.adj[mode][a].append(b)
            self.adj[mode][b].append(a)
        for lists in self.adj.values():
            for neighbors in lists:
                neighbors.sort()
        self.any = [sorted({v for mode in MODES for v in self.adj[mode][u]})
                    for u in range(self.size)]
        self.dist = [self._distances(u) for u in range(self.size)]

    def _distances(self, start):
        distances = [-1] * self.size
        distances[start] = 0
        queue = deque([start])
        while queue:
            u = queue.popleft()
            for v in self.any[u]:
                if distances[v] == -1:
                    distances[v] = distances[u] + 1
                    queue.append(v)
        return distances


def _random_words(seed):
    value = seed & MASK
    while True:
        value = (value + 0x6D2B79F5) & MASK
        mixed = ((value ^ (value >> 15)) * (value | 1)) & MASK
        mixed ^= (mixed + ((mixed ^ (mixed >> 7)) * (mixed | 61))) & MASK
        yield mixed ^ (mixed >> 14)


def new_game(board, seed=0, overrides=None):
    config = deepcopy({**DEFAULT, **(overrides or {})})
    need = config["detectives"] + 1
    if len(board.starts) < need:
        raise ValueError("not enough start candidates")
    rng = _random_words(seed)
    for minimum in range(config["minStartDistance"], 0, -1):
        for _ in range(200):
            drawn = list(board.starts)
            for i in range(len(drawn) - 1, 0, -1):
                j = (next(rng) * (i + 1)) >> 32
                drawn[i], drawn[j] = drawn[j], drawn[i]
            fugitive, *detectives = drawn[:need]
            if all(board.dist[fugitive][d] >= minimum for d in detectives):
                belief = sorted(s for s in board.starts
                                if all(board.dist[s][d] >= minimum for d in detectives))
                state = {
                    "config": config, "startDistance": minimum, "round": 1, "phase": "fugitive",
                    "fugitive": {"pos": fugitive, "log": [], "tickets": {
                        **config["fugitiveTickets"], "black": config["blackTickets"],
                        "double": config["doubleMoves"],
                    }},
                    "detectives": [{"pos": pos, "tickets": config["detectiveTickets"].copy(),
                                    "movedThisRound": False} for pos in detectives],
                    "belief": belief, "winner": None, "endReason": None,
                }
                return _begin_fugitive(board, state)
    raise ValueError("could not place the fugitive away from the detectives")


def legal_actions(board, state):
    phase = state["phase"]
    if phase == "over":
        return []
    detectives = state["detectives"]
    if phase == "detectives":
        occupied = {d["pos"] for d in detectives}
        return [
            {"by": "detective", "index": i, "to": to, "ticket": mode}
            for i, d in enumerate(detectives) if not d["movedThisRound"]
            for mode in MODES if d["tickets"][mode] > 0
            for to in board.adj[mode][d["pos"]] if to not in occupied
        ]
    pos, tickets = state["fugitive"]["pos"], state["fugitive"]["tickets"]
    moves = [
        {"by": "fugitive", "to": to, "ticket": mode}
        for mode in MODES if tickets[mode] > 0 for to in board.adj[mode][pos]
    ]
    if tickets["black"] > 0:
        moves.extend({"by": "fugitive", "to": to, "ticket": "black"} for to in board.any[pos])
    if phase == "fugitive" and tickets["double"] > 0:
        return moves + [{**move, "double": True} for move in moves]
    return moves


def _finish(state, winner, reason):
    state.update(phase="over", winner=winner, endReason=reason)
    return state


def _begin_fugitive(board, state, phase="fugitive"):
    state["phase"] = phase
    return state if legal_actions(board, state) else _finish(state, "detectives", "fugitiveStuck")


def apply(board, state, action):
    action = dict(action)
    if action.get("double") is False:
        del action["double"]
    if action not in legal_actions(board, state):
        raise ValueError(f"illegal action: {action}")
    state = deepcopy(state)
    fugitive = state["fugitive"]
    detectives = state["detectives"]
    config = state["config"]
    to, ticket = action["to"], action["ticket"]
    if action["by"] == "fugitive":
        double = action.get("double", False)
        fugitive["tickets"][ticket] -= 1
        fugitive["tickets"]["double"] -= int(double)
        fugitive["pos"] = to
        revealed = len(fugitive["log"]) + 1 in config["revealMoves"]
        fugitive["log"].append({"ticket": ticket, "to": to, "revealed": revealed})
        occupied = {d["pos"] for d in detectives}
        if to in occupied:
            return _finish(state, "detectives", "captured")
        if revealed:
            state["belief"] = [to]
        else:
            modes = MODES if ticket == "black" else (ticket,)
            spread = {v for u in state["belief"] for mode in modes for v in board.adj[mode][u]}
            state["belief"] = sorted(spread - occupied)
        if double:
            return _begin_fugitive(board, state, "fugitiveSecond")
        state["phase"] = "detectives"
        for d in detectives:
            d["movedThisRound"] = False
        return state if legal_actions(board, state) else _finish(state, "fugitive", "detectivesStuck")

    detective = detectives[action["index"]]
    detective["tickets"][ticket] -= 1
    fugitive["tickets"][ticket] += 1
    detective.update(pos=to, movedThisRound=True)
    if to == fugitive["pos"]:
        return _finish(state, "detectives", "captured")
    state["belief"] = [pos for pos in state["belief"] if pos != to]
    if legal_actions(board, state):
        return state
    if state["round"] >= round_limit(config):
        return _finish(state, "fugitive", "survived")
    state["round"] += 1
    return _begin_fugitive(board, state)


def observe(state, side):
    if side == "fugitive" or state["phase"] == "over":
        return state
    fugitive = state["fugitive"]
    log = fugitive["log"]
    return {**state, "fugitive": {
        **fugitive,
        "pos": fugitive["pos"] if log and log[-1]["revealed"] else None,
        "log": [entry if entry["revealed"] else {**entry, "to": None} for entry in log],
    }}


def digest(state):
    fugitive = state["fugitive"]
    ticket_text = lambda tickets, modes: ".".join(str(tickets[mode]) for mode in modes)
    detectives = [
        f'{d["pos"]}:{ticket_text(d["tickets"], MODES)}:{int(d["movedThisRound"])}'
        for d in state["detectives"]
    ]
    log = [f'{e["ticket"]}:{e["to"]}:{int(e["revealed"])}' for e in fugitive["log"]]
    return "|".join(map(str, (
        state["round"], PHASES[state["phase"]], fugitive["pos"], ticket_text(fugitive["tickets"], TICKETS),
        ",".join(detectives), ".".join(map(str, state["belief"])),
        state["winner"] or "-", state["endReason"] or "-", ",".join(log),
    )))
