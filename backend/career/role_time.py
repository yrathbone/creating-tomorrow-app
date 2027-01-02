"""(#743) Time in a role, worked out from its saved dates.

The job comparison sends this with each role so that the AI never has to work it out: the AI is not otherwise told the current
date, and it guessed. Saved dates are free text. Imports write "MM/YY" and "Present"; typed entries can be anything. A date that
is missing or cannot be read is reported, never filled in. Month-only dates give "about" figures: a finished role counts its first
and last month, and a current role is counted to the last full month. A date with only a year gives the certain minimum.
"""
import datetime
import re

_CURRENT = "current"
_CURRENT_WORDS = {"present", "current", "currently", "now", "ongoing", "to date", "till date", "today", "present day"}
_MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")
_MONTH_NUMBERS = {spelling: number for number, name in enumerate(_MONTHS, 1) for spelling in (name.lower(), name[:3].lower())}
_MONTH_NUMBERS["sept"] = 9

_MONTH_YEAR = re.compile(r"(\d{1,2})[/.-](\d{2}|\d{4})")                   # 04/25, 4/2025, 04-2025
_MONTH_DAY_YEAR = re.compile(r"(\d{1,2})[/.-]\d{1,2}[/.-](\d{2}|\d{4})")   # 04/15/2025 (the day is not used)
_YEAR_MONTH = re.compile(r"((?:19|20)\d{2})[/.-](\d{1,2})(?:[/.-]\d{1,2})?")  # 2025-04, 2025-04-15
_NAMED = re.compile(r"([a-z]+)[.,]?\s*(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?'?(\d{2}|\d{4})")  # April 2025, Apr '25, April 15, 2025
_YEAR = re.compile(r"(?:19|20)\d{2}")


def _full_year(text: str) -> int:
    """Two-digit years as the Career Profile page sorts them: 00 to 49 are 2000s, 50 to 99 are 1900s."""
    year = int(text)
    if len(text) == 4:
        return year
    return year + (2000 if year < 50 else 1900)


def _read(text: str):
    """"current", (year, month), (year, None) when only a year is saved, or None when the text cannot be read."""
    cleaned = re.sub(r"\s*([/.-])\s*", r"\1", " ".join(text.lower().split())).rstrip(".")
    if cleaned in _CURRENT_WORDS:
        return _CURRENT
    if _YEAR.fullmatch(cleaned):
        return int(cleaned), None
    if found := _MONTH_YEAR.fullmatch(cleaned) or _MONTH_DAY_YEAR.fullmatch(cleaned):
        month, year = int(found[1]), _full_year(found[2])
    elif found := _YEAR_MONTH.fullmatch(cleaned):
        month, year = int(found[2]), int(found[1])
    elif found := _NAMED.fullmatch(cleaned):
        month, year = _MONTH_NUMBERS.get(found[1], 0), _full_year(found[2])
    else:
        return None
    return (year, month) if 1 <= month <= 12 else None


def _bounds(date: tuple[int, int | None]) -> tuple[int, int]:
    """The earliest and latest month a saved date can mean, counted in months."""
    year, month = date
    return (year * 12 + (month or 1) - 1, year * 12 + (month or 12) - 1)


def _name(date: tuple[int, int | None]) -> str:
    year, month = date
    return f"{_MONTHS[month - 1]} {year}" if month else str(year)


def _plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


def _about(months: int) -> str:
    if months < 12:
        return f"about {_plural(months, 'month')}"
    years, rest = divmod(months, 12)
    length = _plural(years, "year") + (f" and {_plural(rest, 'month')}" if rest else "")
    return f"about {months} months ({length})"


def describe_role_time(start: str | None, end: str | None, today: datetime.date) -> str:
    """How long a role with these saved dates has lasted, as one line for the AI."""
    start_text, end_text = (start or "").strip(), (end or "").strip()
    if not start_text:
        return "not known: no start date is saved" if end_text else "not known: no dates are saved"
    first = _read(start_text)
    if first is None or first == _CURRENT:
        return "not known: the saved start date cannot be read as a month or year"
    if not end_text:
        return "not known: no end date is saved, so do not treat this role as current or finished"
    last = _read(end_text)
    if last is None:
        return "not known: the saved end date cannot be read as a month or year"

    this_month = today.year * 12 + today.month - 1
    start_low, start_high = _bounds(first)
    if start_low > this_month:
        return "not known: the saved start date is after today"
    if last != _CURRENT and _bounds(last)[1] < start_low:
        return "not known: the saved end date is before the start date"
    ongoing = last == _CURRENT or _bounds(last)[0] > this_month  # an end date still ahead has not ended the role yet

    if first[1] and (ongoing or last[1]):
        if not ongoing:
            return f"{_about(_bounds(last)[0] - start_low + 1)}, {_name(first)} to {_name(last)}"
        months = this_month - start_low
        if not months:
            return f"less than 1 month, it started in {_name(first)}"
        ahead = "" if last == _CURRENT else f" (the saved end date, {_name(last)}, is still ahead)"
        return f"{_about(months)}, {_name(first)} to now{ahead}"

    # Through the last full month: an end saved as this year may still be ahead.
    certain = (this_month - 1 if ongoing else min(_bounds(last)[0], this_month - 1)) - start_high + 1
    if certain < 2:
        return "not known: only the year is saved for a date"
    return f"at least {certain} months; only the year is saved for a date, so the exact length is not known"
