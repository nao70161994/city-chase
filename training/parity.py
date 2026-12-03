"""Check Python against fixtures exported by JavaScript."""

import argparse
from collections import defaultdict
import json
from pathlib import Path

from .engine import Board, TICKETS, apply, digest, legal_actions, new_game, observe
from .features import features, raw_record


def _check(actual, expected, location):
    if actual != expected:
        raise ValueError(f"{location}: Python and JavaScript differ")


def _encoded_actions(board, state):
    encoded = []
    for action in legal_actions(board, state):
        ticket = TICKETS.index(action["ticket"])
        if action["by"] == "fugitive":
            encoded.append([action["to"], ticket, int(action.get("double", False))])
        else:
            encoded.append([action["index"], action["to"], ticket])
    return encoded


def verify(maps, fixture):
    boards = [Board(game_map) for game_map in maps]
    samples = defaultdict(list)
    for sample in fixture["features"]:
        samples[sample["game"], sample["step"]].append(sample)
    for game_id, game in enumerate(fixture["games"]):
        board = boards[game["m"]]
        state = new_game(board, game["seed"])
        _check(len(game["digests"]), len(game["actions"]) + 1, f"game {game_id}: digest count")
        for step, expected in enumerate(game["digests"]):
            location = f"game {game_id}, step {step}"
            _check(digest(state), expected, f"{location}: digest")
            for sample in samples.pop((game_id, step), []):
                side = "detectives" if state["phase"] == "detectives" else "fugitive"
                _check((side, game["m"]), (sample["side"], sample["m"]), f"{location}: sample metadata")
                record = raw_record(observe(state, side), side)
                _check(record, sample["record"], f"{location}: observation")
                _check(_encoded_actions(board, state), sample["la"], f"{location}: legal actions")
                _check(features(board, record, state["config"]),
                       {key: sample[key] for key in ("x", "g")}, f"{location}: features")
            if step < len(game["actions"]):
                state = apply(board, state, game["actions"][step])
        _check(state["phase"], "over", f"game {game_id}: terminal phase")
        _check((state["winner"], state["endReason"], state["round"]),
               (game["winner"], game["endReason"], game["rounds"]), f"game {game_id}: result")
    _check(dict(samples), {}, "unmatched feature samples")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", nargs="?", type=Path, default=Path("data"))
    args = parser.parse_args()
    maps = json.loads((args.directory / "maps.json").read_text(encoding="utf-8"))
    fixture = json.loads((args.directory / "parity.json").read_text(encoding="utf-8"))
    verify(maps, fixture)
    steps = sum(len(game["digests"]) for game in fixture["games"])
    print(f"Parity OK: {len(fixture['games'])} games, {steps} states, {len(fixture['features'])} feature samples")


if __name__ == "__main__":
    main()
