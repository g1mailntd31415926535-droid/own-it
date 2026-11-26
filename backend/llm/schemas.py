"""Explicit, validated output schemas for every LLM task (pydantic v2)."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator


def _clip(s: str, n: int) -> str:
    return (s or "").strip()[:n]


class KeywordItem(BaseModel):
    keyword: str
    explanation: str = ""
    category: str = "General"
    significance: int | None = Field(None, ge=1, le=5)
    context_quote: str = ""
    segment_id: int | None = None

    @field_validator("keyword")
    @classmethod
    def _k(cls, v):
        v = _clip(v, 80)
        if not v:
            raise ValueError("empty keyword")
        return v


class KeywordsResult(BaseModel):
    keywords: list[KeywordItem] = Field(default_factory=list, max_length=12)


class Point(BaseModel):
    text: str
    segment_ids: list[int] = Field(default_factory=list)


class AnalysisResult(BaseModel):
    main_arguments: list[Point] = Field(default_factory=list)
    important_concepts: list[Point] = Field(default_factory=list)
    worth_researching: list[str] = Field(default_factory=list)
    open_questions: list[str] = Field(default_factory=list)


class SummaryResult(BaseModel):
    title: str = ""
    overview: str = ""
    main_arguments: list[str] = Field(default_factory=list)
    important_concepts: list[str] = Field(default_factory=list)
    research_topics: list[str] = Field(default_factory=list)


class ChatResult(BaseModel):
    from_transcript: str = Field("", description="What the speaker actually said, only from the transcript")
    additional_knowledge: str = Field("", description="Knowledge added by the AI, not said by the speaker")
    cited_segment_ids: list[int] = Field(default_factory=list)


class ResearchReply(BaseModel):
    guidance: str
    suggested_questions: list[str] = Field(default_factory=list)
    search_queries: list[str] = Field(default_factory=list)


Focus = Literal["unclear_claim", "misconception", "missing_causal_explanation", "practical_application",
                "exception", "limitation", "trade_off", "definition"]


class ExamPlan(BaseModel):
    """Internal examiner notes built from the finalized presentation transcript (never shown during closed-book)."""
    claims: list[str] = Field(default_factory=list, max_length=8)
    misconceptions: list[str] = Field(default_factory=list, max_length=5)
    gaps: list[str] = Field(default_factory=list, max_length=5)
    objectives: list[str] = Field(default_factory=list, max_length=6)


AnswerVerdict = Literal["none", "correct", "incomplete", "incorrect", "no_answer"]


class DefenseQuestion(BaseModel):
    question: str
    objective: str = ""                 # the specific knowledge this question tests (stored, used for de-duplication)
    level: int = Field(3, ge=1, le=5)
    focus: Focus = "unclear_claim"
    previous_answer: AnswerVerdict = "none"   # examiner's reading of the previous answer (drives adaptation)
    referenced_claim: str = ""
    rationale: str = ""
    answer_shows: str = ""              # what the previous answer demonstrated (carried in the defense state)
    answer_error: str = ""              # misconception / missing idea in the previous answer
    builds_on: str = ""                 # words of the previous answer this question responds to (grounded)

    @field_validator("focus", mode="before")
    @classmethod
    def _f(cls, v):
        allowed = {"unclear_claim", "misconception", "missing_causal_explanation", "practical_application",
                   "exception", "limitation", "trade_off", "definition"}
        return v if v in allowed else "unclear_claim"

    @field_validator("previous_answer", mode="before")
    @classmethod
    def _pa(cls, v):
        return v if v in {"none", "correct", "incomplete", "incorrect", "no_answer"} else "none"

    @field_validator("question")
    @classmethod
    def _q(cls, v):
        v = _clip(v, 400)
        if len(v) < 10:
            raise ValueError("question too short")
        return v


CriterionStatus = Literal["assessed", "unverified", "not_assessed"]


class Criterion(BaseModel):
    score: int | None = Field(None, ge=0, le=100)
    status: CriterionStatus = "assessed"
    evidence: list[str] = Field(default_factory=list)
    comment: str = ""


class Issue(BaseModel):
    type: Literal["incorrect", "incomplete", "not_discussed", "unverifiable"]
    quote: str = ""
    explanation: str = ""
    correction: str = ""
    serious: bool = False


class Speaking(BaseModel):
    structure: str = ""
    clarity: str = ""
    fluency: str = ""
    note: str = "Speaking skills are evaluated separately and do not affect the knowledge score."


class EvaluationResult(BaseModel):
    accuracy: Criterion
    understanding: Criterion
    application: Criterion
    critical_thinking: Criterion
    highest_level_demonstrated: int | None = Field(None, ge=1, le=5)
    confidence: Literal["high", "medium", "low"] = "medium"   # examiner's own certainty about the facts
    demonstrated_understanding: list[str] = Field(default_factory=list)
    issues: list[Issue] = Field(default_factory=list)
    knowledge_gaps: list[str] = Field(default_factory=list)
    corrected_explanations: list[str] = Field(default_factory=list)
    next_topics: list[str] = Field(default_factory=list)
    improvement_actions: list[str] = Field(default_factory=list)
    speaking: Speaking = Field(default_factory=Speaking)
