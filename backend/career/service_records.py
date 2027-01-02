"""Military and volunteer service on a resume (#730).

Saved service prints under its own headings, in the member's own saved words and dates. Plain code builds these lines; the writer never
sees or writes them. Work that is also on the jobs list is moved under the same headings, so voluntary work is not listed as a paid job,
and the member can leave either kind off.
"""
import re

from career import provenance, saved_roles
from resume_builder import date_key

KINDS = (("military", "MILITARY SERVICE"), ("volunteer", "VOLUNTEER SERVICE"))

# "Volunteer Tutor" is voluntary work. A title that starts with "Volunteer" and has one of these words is the work of running volunteers.
_RUNS_VOLUNTEERS = frozenset(
    "administrator coordination coordinator director engagement head lead management manager officer organiser organizer "
    "program programme programs recruiter recruitment relations resources service services specialist supervisor".split())
_VOLUNTARY_WORDS = frozenset(("volunteer", "voluntary", "unpaid"))


def says_volunteer(title) -> bool:
    """Does the member's own job title say the work was voluntary? "Volunteer", "Food Bank Volunteer", "Volunteer Tutor" or "(unpaid)" do;
    "Volunteer Coordinator" and "Director of Volunteers" name work about volunteers and do not."""
    text = str(title or "").casefold()
    if re.search(r"\(\s*(?:volunteer|voluntary|unpaid)\s*\)", text):
        return True
    words = _words(text)
    if not words:
        return False
    return words[-1] == "volunteer" or (words[0] == "volunteer" and _RUNS_VOLUNTEERS.isdisjoint(words))


def _words(text) -> tuple[str, ...]:
    return tuple(re.findall(r"\w+", str(text or "").casefold()))


def _year(value) -> str:
    key = date_key(str(value or ""))
    if key == "Present":
        return key
    found = re.search(r"\b(?:19|20)\d\d\b", key)
    return found.group(0) if found else ""


def _same_work(job: dict, record: dict) -> bool:
    """Is this saved job the same work as this saved service record? Same organization and role, and no year that disagrees, so a paid job
    held at the same place in other years stays a job."""
    def role_words(title):
        return [w for w in _words(title) if w not in _VOLUNTARY_WORDS]

    if _words(job.get("organization")) != _words(record.get("organization")) or role_words(job.get("title")) != role_words(record.get("role")):
        return False
    years = [(_year(job.get(k)), _year(record.get(k))) for k in ("start_date", "end_date")]
    return all(a == b for a, b in years if a and b)


def _kind_of(job: dict, service: dict) -> tuple[str, int | None] | None:
    """(kind, which record) when a saved job is service: ("volunteer", None) when only its title says so, None when it is just a job."""
    for kind, _ in KINDS:
        for i, record in enumerate(service.get(kind) or []):
            if _same_work(job, record):
                return kind, i
    return ("volunteer", None) if says_volunteer(job.get("title")) else None


def _lines(*blocks) -> list[str]:
    """Saved text as resume lines: one per line the member typed, blanks and internal "Skill:" labels dropped, the same words never twice."""
    lines, seen = [], set()
    for block in blocks:
        for line in str(block or "").split("\n"):
            key = _words(line)
            if key and key not in seen and not provenance.is_skill_label(line):
                seen.add(key)
                lines.append(line.strip())
    return lines


def _entry(record: dict, same_jobs: list[dict]) -> dict:
    """One saved record as printed. What was saved on the matching job is added, so moving it loses none of the member's words."""
    return {"title": str(record.get("role") or "").strip(), "subtitle": saved_roles.heading_line(record),
            "bullets": _lines(record.get("duties"), record.get("achievements"), *(job.get("description") for job in same_jobs))}


def as_roles(service: dict | None) -> list[dict]:
    """(#732) The member's included service records as the claim check reads a role: what they did in service backs what a resume says."""
    return [{"title": str(record.get("role") or ""), "organization": str(record.get("organization") or ""), "lines": _lines(record.get("duties"), record.get("achievements"))}
            for kind, _ in KINDS if service and service.get(f"include_{kind}", True) for record in service.get(kind) or []]


def left_off(role_records: list[dict], service: dict) -> list[dict]:
    """The saved jobs that are service of a kind the member chose to leave off this resume."""
    found = [(job, _kind_of(job, service)) for job in role_records]
    return [job for job, kind in found if kind and not service.get(f"include_{kind[0]}", True)]


def place(resume: dict, role_records: list[dict], service: dict | None) -> dict:
    """The resume with the member's service under its own headings. `service` holds the saved "military" and "volunteer" records and the
    choices "include_military" and "include_volunteer". Only these saved records and jobs can fill a section: anything a draft put under
    "service_sections" is dropped. The input is not changed."""
    out = {k: v for k, v in resume.items() if k != "service_sections"}
    if service is None:
        return out
    kinds = [_kind_of(job, service) for job in role_records]
    jobs = [j for j in out.get("experience") or [] if isinstance(j, dict)]
    stay, voluntary_jobs = [], []
    for job, r in zip(jobs, saved_roles.tied_records(out, role_records)):
        kind = None if r is None else kinds[r]
        if kind is None:
            stay.append(job)
        elif kind[1] is None:  # no service record: the checked job entry itself moves
            voluntary_jobs.append({"title": job.get("title", ""), "subtitle": job.get("subtitle", ""), "bullets": list(job.get("bullets") or [])})
    sections = []
    for kind, heading in KINDS:
        if not service.get(f"include_{kind}", True):
            continue
        entries = [_entry(record, [job for job, found in zip(role_records, kinds) if found == (kind, i)])
                   for i, record in enumerate(service.get(kind) or [])]
        if kind == "volunteer":
            entries += voluntary_jobs
        if entries:
            sections.append({"heading": heading, "entries": entries})
    out["experience"] = stay
    if sections:
        out["service_sections"] = sections
    return out
