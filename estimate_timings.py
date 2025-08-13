#!/usr/bin/env python3
"""
estimate_timings.py
-------------------
Read a transcript JSON (list of turns, w/o startTime/endTime) and write a new JSON
with estimated startTime/endTime for each turn. Uses `textstat` if available to
get robust word/sentence counts and readability; otherwise falls back to simple logic.

New feature:
- narrator lead-in pause: add a small extra pause BEFORE narrator turns when
  those turns don't already specify a startTime (so it feels like a beat).
  Configure via --narrator-leadin (seconds). Default 0.8s.

Usage:
  python estimate_timings.py --input input.json --output output.json
  # optional tuning:
  --default-wpm 130
  --gap-between-turns 0.2
  --pause-period 0.45 --pause-comma 0.2 --pause-newline 0.55
  --speaker-wpm "Alice:140,Bob:120,Narrator:115"
  --narrator-leadin 0.8
"""

import argparse
import json
import re
from typing import Any, Dict, List

# Try to import textstat; if not installed, we fall back gracefully.
try:
    import textstat  # type: ignore
    HAS_TEXTSTAT = True
except Exception:
    HAS_TEXTSTAT = False


def parse_speaker_wpm(arg: str) -> Dict[str, float]:
    mapping: Dict[str, float] = {}
    if not arg:
        return mapping
    for part in arg.split(","):
        if ":" in part:
            name, val = part.split(":", 1)
            name = name.strip()
            try:
                mapping[name] = float(val.strip())
            except ValueError:
                pass
    return mapping


def wc_textstat(s: str) -> int:
    return int(textstat.lexicon_count(s or "", removepunct=True))


def sc_textstat(s: str) -> int:
    return int(textstat.sentence_count(s or ""))


_WORD_REGEX = re.compile(r"[A-Za-z0-9']+")
def wc_fallback(s: str) -> int:
    return len(_WORD_REGEX.findall(s or ""))


def sc_fallback(s: str) -> int:
    if not s:
        return 0
    return len([seg for seg in re.split(r"[.!?]+", s) if seg.strip()])


def count_punct(s: str) -> Dict[str, int]:
    s = s or ""
    return {
        "periods": len(re.findall(r"[.!?]", s)),
        "commas": len(re.findall(r"[,;:]", s)),
        "newlines": len(re.findall(r"\n", s)),
    }


def clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def complexity_speed_factor(text: str) -> float:
    """
    Use textstat to adjust speaking speed a bit based on readability.
    Returns multiplier ~ [0.90, 1.07]. Higher readability -> slightly faster.
    """
    if not HAS_TEXTSTAT or not text:
        return 1.0
    try:
        ease = float(textstat.flesch_reading_ease(text))
    except Exception:
        return 1.0

    if ease <= 30:
        return 0.90
    if ease >= 90:
        return 1.07
    return 0.90 + (ease - 30) * (1.07 - 0.90) / (90 - 30)


def estimate_durations_seconds(
    text: str,
    base_wpm: float,
    pause_period: float,
    pause_comma: float,
    pause_newline: float,
    min_turn_sec: float,
    max_turn_sec: float,
) -> float:
    if HAS_TEXTSTAT:
        words = int(textstat.lexicon_count(text or "", removepunct=True))
        sents = int(textstat.sentence_count(text or ""))  # noqa: F841  # not used directly but available
    else:
        words = wc_fallback(text)
        sents = sc_fallback(text)  # noqa: F841

    wpm = max(50.0, float(base_wpm)) * complexity_speed_factor(text)
    words_per_sec = wpm / 60.0
    sec = words / max(1e-6, words_per_sec)

    p = count_punct(text)
    sec += p["periods"] * pause_period
    sec += p["commas"] * pause_comma
    sec += p["newlines"] * pause_newline

    if words == 0:
        sec = min(sec, 0.5)

    sec = clamp(sec, min_turn_sec, max_turn_sec)
    return sec


def estimate_timings_for_transcript(
    turns: List[Dict[str, Any]],
    default_wpm: float = 130.0,
    speaker_wpm: Dict[str, float] = None,
    pause_period: float = 0.45,
    pause_comma: float = 0.20,
    pause_newline: float = 0.55,
    gap_between_turns: float = 0.15,
    min_turn_sec: float = 0.9,
    max_turn_sec: float = 30.0,
    narrator_leadin: float = 0.8,   # <-- extra pause BEFORE narrator (when estimating)
) -> List[Dict[str, Any]]:
    """
    Returns a NEW list with startTime/endTime/turn filled where missing.
    Respects existing times and keeps monotonic order.
    Adds a small extra pause before narrator turns (only when their start is missing).
    """
    speaker_wpm = speaker_wpm or {}

    out: List[Dict[str, Any]] = []
    for i, t in enumerate(turns):
        clone = dict(t) if t is not None else {}
        if "turn" not in clone:
            clone["turn"] = i
        out.append(clone)

    prev_end = 0.0

    for i, t in enumerate(out):
        text = str(t.get("content") or t.get("text") or "")
        speaker = str(t.get("speaker") or "")
        is_narr = bool(re.search(r"narrator", speaker, re.I))

        base_wpm = speaker_wpm.get(speaker, default_wpm + (5 if is_narr else 0))

        has_start = isinstance(t.get("startTime"), (int, float))
        has_end   = isinstance(t.get("endTime"), (int, float))

        # base start anchor for this turn (may include narrator lead-in)
        start_anchor = prev_end
        if is_narr and not has_start:
            start_anchor += max(0.0, float(narrator_leadin))

        if has_start and has_end:
            if t["startTime"] < prev_end:
                t["startTime"] = prev_end
            if t["endTime"] <= t["startTime"]:
                t["endTime"] = t["startTime"] + min_turn_sec
            prev_end = float(t["endTime"]) + gap_between_turns
            continue

        if has_start and not has_end:
            dur = estimate_durations_seconds(
                text, base_wpm, pause_period, pause_comma, pause_newline, min_turn_sec, max_turn_sec
            )
            t["endTime"] = float(t["startTime"]) + dur
            prev_end = float(t["endTime"]) + gap_between_turns
            continue

        if (not has_start) and has_end:
            dur = estimate_durations_seconds(
                text, base_wpm, pause_period, pause_comma, pause_newline, min_turn_sec, max_turn_sec
            )
            start_guess = float(t["endTime"]) - dur
            t["startTime"] = max(start_anchor, start_guess)  # <-- use anchor w/ narrator lead-in
            if t["startTime"] >= t["endTime"]:
                t["endTime"] = float(t["startTime"]) + min_turn_sec
            prev_end = float(t["endTime"]) + gap_between_turns
            continue

        # neither start nor end -> estimate both
        dur = estimate_durations_seconds(
            text, base_wpm, pause_period, pause_comma, pause_newline, min_turn_sec, max_turn_sec
        )
        t["startTime"] = start_anchor  # <-- use anchor w/ narrator lead-in
        t["endTime"] = t["startTime"] + dur
        prev_end = float(t["endTime"]) + gap_between_turns

    return out


def main():
    import argparse
    ap = argparse.ArgumentParser(description="Estimate start/end times for transcript turns.")
    ap.add_argument("--input", "-i", required=True, help="Path to input JSON (list or object with 'turns')")
    ap.add_argument("--output", "-o", default="-", help="Path to output JSON, or '-' for stdout")
    ap.add_argument("--default-wpm", type=float, default=130.0, help="Default words-per-minute")
    ap.add_argument("--speaker-wpm", type=str, default="", help="Comma list mapping, e.g. 'Alice:140,Bob:120'")
    ap.add_argument("--pause-period", type=float, default=0.45, help="Pause per sentence terminator (.!?), seconds")
    ap.add_argument("--pause-comma", type=float, default=0.20, help="Pause per comma/semicolon/colon, seconds")
    ap.add_argument("--pause-newline", type=float, default=0.55, help="Pause per newline, seconds")
    ap.add_argument("--gap-between-turns", type=float, default=0.15, help="Spacing between turns, seconds")
    ap.add_argument("--min-turn-sec", type=float, default=0.9, help="Minimum duration for any turn, seconds")
    ap.add_argument("--max-turn-sec", type=float, default=30.0, help="Maximum duration for any turn, seconds")
    ap.add_argument("--narrator-leadin", type=float, default=0.8, help="Extra pause BEFORE narrator turns, seconds")
    args = ap.parse_args()

    with open(args.input, "r", encoding="utf-8") as f:
        data = json.load(f)

    # Support both list and {"turns": [...]}
    if isinstance(data, dict) and "turns" in data:
        turns = data["turns"]
        wrap_in_object = True
    else:
        turns = data
        wrap_in_object = False

    turns_out = estimate_timings_for_transcript(
        turns,
        default_wpm=args.default_wpm,
        speaker_wpm=parse_speaker_wpm(args.speaker_wpm),
        pause_period=args.pause_period,
        pause_comma=args.pause_comma,
        pause_newline=args.pause_newline,
        gap_between_turns=args.gap_between_turns,
        min_turn_sec=args.min_turn_sec,
        max_turn_sec=args.max_turn_sec,
        narrator_leadin=args.narrator_leadin,
    )

    out_obj = {"turns": turns_out} if wrap_in_object else turns_out
    out_json = json.dumps(out_obj, ensure_ascii=False, indent=2)

    if args.output == "-" or args.output.lower() == "stdout":
        print(out_json)
    else:
        with open(args.output, "w", encoding="utf-8") as f:
            f.write(out_json)


if __name__ == "__main__":
    main()
