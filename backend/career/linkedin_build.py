"""
Build my LinkedIn: drafts the wording for each LinkedIn profile section from the person's own saved Career Profile and,
if they choose, a resume they upload for this one request.

It writes wording only. Nothing is posted to LinkedIn, nothing is saved, and nothing is added to the Career Profile: the
person copies the text into LinkedIn themselves. Every line must come from what was supplied. A missing detail becomes a
question for the person to answer, never a guess, and a resume can add detail only to a role the Career Profile already has.
"""
import os

import anthropic

from llm_utils import describe_provider_error, log_usage, with_untrusted_rule

MODEL = os.environ.get("CT_MODEL", "claude-sonnet-5")
MAX_TOKENS = 16000
MAX_HEADLINE_CHARS = 220
MAX_HEADLINE_OPTIONS = 3
MAX_BULLETS_PER_ROLE = 4
MAX_SKILLS = 60
MAX_QUESTIONS = 10

BUILD_SYSTEM_PROMPT = """You are Nova, helping someone write the sections of their LinkedIn profile from their own confirmed Career Profile.

Use only facts that appear in the CAREER PROFILE, and in the resume text if one is supplied. Never invent a job, employer, title, date, credential, skill, number, result or tool. Rephrase and tighten what is there; do not add to it.

A resume, if supplied, may add detail to a role that is already in the Career Profile (matching by title, employer and dates). It may not add a role, employer, credential or skill that the Career Profile does not already have. If the resume mentions one of those, ask about it in the questions instead.

Write these five parts:
1. headline_options: up to 3 headlines, each at most 220 characters, in the person's own terms. Make the options genuinely different from one another (for example one led by the role, one by the function or sector, one by a specific skill or workflow). Where the profile supports the actual job title, a specific function and a specific skill, include one succinct, search-oriented option that names all three. Spell out an acronym the first time it appears, but only when its meaning is clear from the profile.
2. about: a short About draft of 3 to 5 sentences, first person, plain language. Open with a sentence that names the role, function or sector in the terms the profile uses. Weave in the supported skills and workflows naturally. Do not use words such as "passionate" or "results-driven" unless the profile itself uses them.
3. experience: one entry for each role in the Career Profile, in the same order, with title, organization and dates exactly as saved, and up to 4 bullets that restate what is saved. Where a bullet's source supports a relevant skill or workflow term, use that term in the wording. If a role has no saved description, give it no bullets and ask a question about it.
4. skills: the skill names already saved, in the shortest clear wording. Do not add skills.
5. questions: up to 10 specific questions that would let the person add real detail where the profile is thin, such as a result, a number, a tool used or the scope of the work. Do not suggest an answer.

Search wording rules, for every part: use only terms the profile or resume actually supports. Do not stuff keywords, repeat a term only to be found, or list terms that the source does not show. Keep support and ownership distinct: "helped", "supported" or "assisted" must not become "led", "owned" or "managed". Keep exact titles, dates, numbers and inequalities (such as "more than" or "under") as written. Never promise search ranking, recruiter attention or results.

Write for LinkedIn readers: clear and specific, with no labels, no markdown and no emoji.

Call the submit_linkedin_draft tool once with all five parts. Do not respond with plain text."""

BUILD_USER_PROMPT_TEMPLATE = """CAREER PROFILE (the person's own saved and confirmed facts):
{profile_text}

{resume_block}

Draft the LinkedIn sections as specified in the system prompt."""

RESUME_BLOCK = """RESUME TEXT (additional detail only, under the resume rules in the system prompt):
{resume_text}"""

NO_RESUME_BLOCK = "No resume was supplied for this draft. Use the Career Profile only."

RETRY_NOTE = """

(Note: a prior attempt at this same request did not come back as a complete, valid tool call. Please produce the full result again as one complete tool call.)"""

BUILD_TOOL = {
    "name": "submit_linkedin_draft",
    "description": "Submit the draft wording for each LinkedIn profile section, and the questions to answer.",
    "input_schema": {
        "type": "object",
        "properties": {
            "headline_options": {"type": "array", "items": {"type": "string"}},
            "about": {"type": "string"},
            "experience": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string"},
                        "organization": {"type": "string"},
                        "dates": {"type": "string"},
                        "bullets": {"type": "array", "items": {"type": "string"}},
                    },
                    "required": ["title", "organization", "bullets"],
                },
            },
            "skills": {"type": "array", "items": {"type": "string"}},
            "questions": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["headline_options", "about", "experience", "skills", "questions"],
    },
}


class LinkedInBuildError(Exception):
    pass


def _diagnose(category: str) -> None:
    print(f"[career.linkedin_build] attempt failed: {category}")


def _clean_list(value, limit: int) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()][:limit]


def _normalise(data: dict) -> dict:
    """Keep the tool's answer to the shape the page expects. A headline over the LinkedIn limit is cut, never rewritten."""
    headlines = [h[:MAX_HEADLINE_CHARS] for h in _clean_list(data.get("headline_options"), MAX_HEADLINE_OPTIONS)]
    experience = []
    for role in data.get("experience") or []:
        if not isinstance(role, dict):
            continue
        title = str(role.get("title") or "").strip()
        organization = str(role.get("organization") or "").strip()
        if not title and not organization:
            continue
        experience.append({
            "title": title,
            "organization": organization,
            "dates": str(role.get("dates") or "").strip(),
            "bullets": _clean_list(role.get("bullets"), MAX_BULLETS_PER_ROLE),
        })
    return {
        "headline_options": headlines,
        "about": str(data.get("about") or "").strip(),
        "experience": experience,
        "skills": _clean_list(data.get("skills"), MAX_SKILLS),
        "questions": _clean_list(data.get("questions"), MAX_QUESTIONS),
    }


def _extract_tool_input(response) -> dict:
    if response.stop_reason == "max_tokens":
        raise ValueError("truncated_response")

    tool_blocks = [
        b for b in response.content
        if getattr(b, "type", None) == "tool_use" and b.name == "submit_linkedin_draft"
    ]
    if not tool_blocks:
        raise ValueError("invalid_json")

    data = tool_blocks[0].input
    required = ("headline_options", "about", "experience", "skills", "questions")
    if [k for k in required if k not in data]:
        raise ValueError("missing_required_field")
    return _normalise(data)


def build_linkedin_draft(profile_text: str, resume_text: str = "") -> dict:
    if not os.environ.get("ANTHROPIC_API_KEY"):
        raise LinkedInBuildError("ANTHROPIC_API_KEY is not set on the server.")
    if not profile_text.strip():
        raise LinkedInBuildError("There is nothing in the Career Profile to build from yet.")

    resume_block = RESUME_BLOCK.format(resume_text=resume_text.strip()) if resume_text.strip() else NO_RESUME_BLOCK
    user_prompt = BUILD_USER_PROMPT_TEMPLATE.format(profile_text=profile_text, resume_block=resume_block)
    client = anthropic.Anthropic()

    for attempt in range(2):  # original attempt + at most one retry
        prompt_for_this_attempt = user_prompt + (RETRY_NOTE if attempt > 0 else "")
        try:
            response = client.messages.create(
                model=MODEL,
                max_tokens=MAX_TOKENS,
                system=with_untrusted_rule(BUILD_SYSTEM_PROMPT),
                tools=[BUILD_TOOL],
                tool_choice={"type": "tool", "name": "submit_linkedin_draft"},
                messages=[{"role": "user", "content": prompt_for_this_attempt}],
            )
        except anthropic.APIError as e:
            _diagnose("provider_error " + describe_provider_error(e))
            raise LinkedInBuildError("We couldn’t build your LinkedIn draft right now. Please try again.") from e

        log_usage("career_linkedin_build", response)
        try:
            return _extract_tool_input(response)
        except ValueError as e:
            _diagnose(str(e))

    raise LinkedInBuildError("We couldn’t build your LinkedIn draft right now. Please try again.")
