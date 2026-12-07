import json
import re
import time
from typing import List, Dict, Any, Optional
from google import genai
from google.genai import types
from app.config import settings
from app.services.ai_errors import GeminiAPIError, classify_gemini_error


class UnsupportedModelError(ValueError):
    """Raised when a client requests a model not supported by backend config."""


class LLMGenerationError(GeminiAPIError):
    """Raised when the Gemini API fails during answer generation."""


def _raise_llm_error(exc: Exception, model_id: str) -> None:
    classified = classify_gemini_error(
        exc, operation="generation", model_id=model_id
    )
    raise LLMGenerationError(
        str(classified),
        status_code=classified.status_code,
        error_type=classified.error_type,
    ) from exc


def _parse_json_response(raw_text: str) -> Any:
    cleaned = (raw_text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    return json.loads(cleaned)


class LLMService:
    _clients: Dict[str, genai.Client] = {}
    _live_models_cache: Optional[set[str]] = None
    _live_models_fetched_at: float = 0.0
    _CACHE_TTL_SECONDS: float = 600.0

    @classmethod
    def _get_client(cls, task: str = "chat") -> genai.Client:
        """
        Returns a cached Gemini API client for the given task ('chat', 'reader',
        'analysis', 'review', 'models'), falling back to GEMINI_API_KEY.
        """
        api_key = settings.get_gemini_api_key(task)
        client = cls._clients.get(api_key)
        if client is None:
            client = genai.Client(api_key=api_key)
            cls._clients[api_key] = client
        return client

    @classmethod
    def _fetch_live_generate_models(cls) -> Optional[set[str]]:
        """
        Best-effort query to Gemini API to verify which configured models support generateContent.
        Returns None if offline or API lookup fails so configured models still work.
        """
        now = time.monotonic()
        if (
            cls._live_models_cache is not None
            and (now - cls._live_models_fetched_at) < cls._CACHE_TTL_SECONDS
        ):
            return cls._live_models_cache

        if not settings.get_gemini_api_key("models"):
            return None

        try:
            client = cls._get_client("models")
            supported: set[str] = set()
            for model in client.models.list():
                actions = getattr(model, "supported_actions", None) or []
                if "generateContent" not in actions:
                    continue
                raw_name = getattr(model, "name", "") or ""
                model_id = raw_name.removeprefix("models/")
                if model_id:
                    supported.add(model_id)

            if supported:
                cls._live_models_cache = supported
                cls._live_models_fetched_at = now
                return supported
        except Exception:
            return None

        return None

    @classmethod
    def get_available_models(cls, verify_live: bool = True) -> List[Dict[str, Any]]:
        """
        Returns centrally configured models, filtered by live Gemini API availability when reachable.
        """
        configured = [dict(m) for m in settings.configured_llm_models]
        if verify_live:
            live_ids = cls._fetch_live_generate_models()
            if live_ids:
                filtered = [m for m in configured if m["id"] in live_ids]
                if filtered:
                    if not any(m["is_default"] for m in filtered):
                        filtered[0]["is_default"] = True
                    return filtered
        return configured

    @classmethod
    def resolve_model(
        cls,
        requested_model: Optional[str],
        task: str = "chat",
    ) -> str:
        """
        Validates and resolves the requested model, defaulting to the designated
        model for the given task when no explicit model is requested.
        """
        available = cls.get_available_models(verify_live=False)
        available_ids = {str(m["id"]) for m in available}

        if not requested_model or not requested_model.strip():
            return settings.get_gemini_model(task)

        candidate = requested_model.strip()
        if candidate not in available_ids:
            raise UnsupportedModelError(
                f"Model '{candidate}' is not supported by the current backend configuration."
            )
        return candidate

    @classmethod
    def generate_standalone_query(
        cls,
        query: str,
        chat_history: List[Dict[str, str]],
        model: Optional[str] = None,
    ) -> str:
        """
        Reformulates the user's latest query to be standalone and self-contained
        by incorporating relevant context from the chat history.
        """
        if not chat_history:
            return query

        client = cls._get_client("default")
        resolved_model = cls.resolve_model(model, task="default")

        history_str = ""
        for msg in chat_history:
            role = "User" if msg.get("sender") == "user" else "Assistant"
            content = msg.get("content", "")
            history_str += f"{role}: {content}\n"

        prompt = f"""Given the following conversation history and a follow-up question, rewrite the follow-up question to be a standalone search query that contains all necessary context (like names, subjects, companies, etc.).
Do NOT answer the question. Just output the standalone query.

Conversation History:
{history_str}
Follow-up Question: {query}

Standalone Query:"""

        try:
            response = client.models.generate_content(
                model=resolved_model,
                contents=prompt,
            )
            condensed = (response.text or "").strip()
            return condensed if condensed else query
        except Exception as e:
            print(f"Error condensing query: {e}")
            return query

    @classmethod
    def generate_answer(
        cls,
        query: str,
        context_chunks: List[Dict[str, Any]],
        chat_history: List[Dict[str, str]],
        model: Optional[str] = None,
    ) -> str:
        """
        Generates a grounded, evidence-linked RAG response based strictly on retrieved context chunks.
        """
        client = cls._get_client("chat")
        resolved_model = cls.resolve_model(model, task="chat")

        sources_text = ""
        distinct_docs = set()
        for idx, chunk in enumerate(context_chunks):
            source_id = idx + 1
            filename = chunk.get("filename", "Unknown Document")
            distinct_docs.add(filename)
            page_num = chunk.get("page_number", "?")
            content = chunk.get("content", "")
            sources_text += f"Source [{source_id}] (Document: {filename}, Page: {page_num}):\n{content}\n\n"

        if not sources_text:
            sources_text = "(No matching source passages were retrieved from the uploaded documents.)\n"

        history_text = ""
        for msg in chat_history:
            role = "User" if msg.get("sender") == "user" else "Assistant"
            content = msg.get("content", "")
            history_text += f"{role}: {content}\n"

        system_instruction = """You are an expert AI PDF Research Assistant named PaperMind.
Your goal is to answer the user's question accurately using ONLY the provided Source chunks.
Follow these strict rules:
1. Ground every factual claim strictly in the Source chunks. Do not extrapolate beyond the provided evidence.
2. If the Source chunks do not contain sufficient evidence to answer the question (or part of it), state clearly what is missing or unsupported. Never fabricate citations or present unsupported claims as established facts.
3. For every claim, fact, or quote, cite the exact Source number inline (e.g. [1], [2]) using ONLY the provided source numbers.
4. When answering cross-paper questions (multiple source documents), clearly distinguish which evidence comes from which paper by referencing the paper name alongside the citation.
5. Structure your response clearly using clean markdown formatting.
6. If the user sends general pleasantries (e.g. "hi", "hello"), respond politely and concisely without requiring source citations.
"""

        prompt = f"""Source Chunks:
{sources_text}

Conversation History (if any):
{history_text}

User's Question:
{query}

Answer:"""

        try:
            response = client.models.generate_content(
                model=resolved_model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    system_instruction=system_instruction,
                    temperature=0.2,
                ),
            )
            text = (response.text or "").strip()
            if not text:
                raise LLMGenerationError("Model returned an empty response.")
            return text
        except LLMGenerationError:
            raise
        except Exception as e:
            _raise_llm_error(e, resolved_model)

    @classmethod
    def explain_selection(
        cls,
        mode: str,
        selected_text: str,
        page_context: str,
        filename: str,
        page_number: int,
        question: Optional[str] = None,
        image_bytes: Optional[bytes] = None,
        model: Optional[str] = None,
    ) -> str:
        """
        Provides contextual academic explanation for selected text, mathematical equations,
        or cropped figures/tables (using multimodal image input when provided).
        """
        client = cls._get_client("reader")
        resolved_model = cls.resolve_model(model, task="reader")

        mode_instructions = {
            "explain": (
                "Explain the selected passage clearly in rigorous yet accessible research terms. "
                "Define technical concepts, connect it to the surrounding page context, and state "
                "explicitly if any detail is not stated on the page."
            ),
            "equation": (
                "Analyze the selected mathematical equation or formal expression. "
                "Break down: (1) Purpose / intuition, (2) Variable & symbol definitions grounded in the page context, "
                "(3) Step-by-step meaning of operations, and (4) Assumptions or constraints."
            ),
            "figure_table": (
                "Analyze the selected figure, chart, diagram, or table shown in the image and page context. "
                "Explain: (1) What is being plotted/tabulated (axes, columns, variables), "
                "(2) Key quantitative or structural takeaways, and (3) How it supports the paper's claims. "
                "Only report values and labels directly visible."
            ),
        }

        instruction = mode_instructions.get(mode, mode_instructions["explain"])
        user_question = (
            f"\nSpecific User Question: {question.strip()}" if question and question.strip() else ""
        )

        text_prompt = f"""Document: {filename} (Page {page_number})

Selected Text / Region OCR:
{selected_text or "(Visual region selection)"}

Surrounding Page Context:
{page_context[:3500]}
{user_question}

Task:
{instruction}"""

        contents: Any
        if image_bytes:
            contents = [
                types.Part.from_bytes(data=image_bytes, mime_type="image/png"),
                text_prompt,
            ]
        else:
            contents = text_prompt

        try:
            response = client.models.generate_content(
                model=resolved_model,
                contents=contents,
                config=types.GenerateContentConfig(
                    system_instruction=(
                        "You are PaperMind, a precise academic research assistant. "
                        "Ground all explanations strictly in the provided paper excerpt, image, and page context."
                    ),
                    temperature=0.2,
                ),
            )
            text = (response.text or "").strip()
            if not text:
                raise LLMGenerationError("Model returned an empty explanation.")
            return text
        except LLMGenerationError:
            raise
        except Exception as e:
            _raise_llm_error(e, resolved_model)

    @classmethod
    def extract_paper_intelligence(
        cls,
        filename: str,
        pages: List[Dict[str, Any]],
        model: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Extracts bibliographic metadata, structured methodology summary, and verbatim smart highlights.
        """
        client = cls._get_client("reader")
        resolved_model = cls.resolve_model(model, task="reader")

        # Build compact page-tagged transcript (up to ~28,000 chars across beginning, middle, end)
        sampled_pages: List[str] = []
        total_chars = 0
        ordered_indices = list(range(len(pages)))
        for idx in ordered_indices:
            p = pages[idx]
            snippet = " ".join((p.get("text") or "").split())[:2600]
            block = f"[PAGE {p['page_number']}]\n{snippet}"
            if total_chars + len(block) > 28000 and idx > 2 and idx < len(pages) - 2:
                continue
            sampled_pages.append(block)
            total_chars += len(block)
            if total_chars >= 30000:
                break

        joined_pages = "\n\n".join(sampled_pages)

        prompt = f"""Analyze this research paper ({filename}) and return a valid JSON object with exactly this schema:
{{
  "metadata": {{
    "title": "string or null",
    "authors": ["string"],
    "publication_year": 2024,
    "venue": "string or null",
    "abstract": "concise abstract or null"
  }},
  "structured_summary": {{
    "objectives": ["string"],
    "methodology": "string",
    "datasets": ["string"],
    "algorithms": ["string"],
    "evaluation_metrics": ["string"],
    "findings": ["string"],
    "limitations": ["string"],
    "future_work": ["string"]
  }},
  "smart_highlights": [
    {{
      "category": "finding|methodology|contribution|limitation|result|future_work",
      "page_number": 1,
      "quote_text": "exact verbatim sentence or short phrase copied directly from that page",
      "note": "brief 1-sentence explanation why this matters"
    }}
  ]
}}

Rules:
- Only use information present in the pages below; use null or [] when unknown.
- In smart_highlights, provide 6 to 12 high-signal verbatim quotes copied EXACTLY from the page text so they can be highlighted on the PDF.
- publication_year must be an integer or null.

Paper Pages:
{joined_pages}"""

        try:
            response = client.models.generate_content(
                model=resolved_model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.1,
                ),
            )
            parsed = _parse_json_response(response.text or "{}")
            return parsed if isinstance(parsed, dict) else {}
        except Exception as e:
            _raise_llm_error(e, resolved_model)

    @classmethod
    def run_research_analysis(
        cls,
        mode: str,
        query_or_claim: str,
        evidence_chunks: List[Dict[str, Any]],
        paper_summaries: List[Dict[str, Any]],
        model: Optional[str] = None,
        task: Optional[str] = None,
    ) -> str:
        """
        Executes multi-paper research intelligence tasks with traceable [N] citations.
        Modes: compare, gaps, verify_claim, contradictions, related_work.
        """
        resolved_task = task or ("review" if mode in {"compare", "related_work"} else "analysis")
        client = cls._get_client(resolved_task)
        resolved_model = cls.resolve_model(model, task=resolved_task)

        summaries_block = ""
        for p in paper_summaries:
            summaries_block += (
                f"- Paper: {p.get('title') or p.get('filename')} "
                f"(Year: {p.get('publication_year') or 'Unknown'})\n"
                f"  Summary: {json.dumps(p.get('structured_summary') or {}, ensure_ascii=False)}\n"
            )

        sources_block = ""
        for idx, chunk in enumerate(evidence_chunks):
            sources_block += (
                f"Source [{idx + 1}] (Document: {chunk.get('filename')}, "
                f"Page: {chunk.get('page_number')}):\n{chunk.get('content')}\n\n"
            )

        if not sources_block:
            sources_block = "(No matching source passages retrieved.)\n"

        task_prompts = {
            "compare": (
                "Produce a thorough Multi-Paper Comparison covering: Research Objectives, Methodologies, "
                "Datasets, Algorithms/Models, Evaluation Metrics, Key Results, and Limitations. "
                "Include a concise Markdown comparison table followed by detailed synthesis."
            ),
            "gaps": (
                "Identify unexplored research gaps, methodological limitations, dataset bottlenecks, "
                "and concrete future research opportunities across the selected papers."
            ),
            "verify_claim": (
                f"Verify the following research claim against the uploaded papers: \"{query_or_claim}\".\n"
                "Start with a clear Verdict (`Supported`, `Partially Supported`, `Contradicted`, or `Insufficient Evidence`), "
                "then separate Supporting Evidence and Contradicting / Caveat Evidence."
            ),
            "contradictions": (
                "Detect conflicting findings, incompatible assumptions, or contradictory conclusions "
                "across the selected papers. If no direct contradictions exist in the provided sources, state that clearly."
            ),
            "related_work": (
                "Synthesize a publication-ready Related Work section organizing these papers by theme, "
                "contrasting their approaches, and positioning remaining open questions."
            ),
        }

        task_desc = task_prompts.get(mode, task_prompts["compare"])

        prompt = f"""Task:
{task_desc}

Focus / Topic (if provided): {query_or_claim or "General across selected papers"}

Structured Paper Metadata:
{summaries_block or "(No cached paper summaries yet.)"}

Traceable Source Passages:
{sources_block}

Strict Grounding Rules:
1. Cite specific Source numbers inline like [1], [2] for every factual claim, comparison cell, or finding.
2. Clearly distinguish which evidence belongs to which paper by naming the paper alongside the citation.
3. Never fabricate citations or use outside knowledge. If the sources lack evidence for an aspect, explicitly state "Insufficient evidence in uploaded documents"."""

        try:
            response = client.models.generate_content(
                model=resolved_model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    system_instruction=(
                        "You are PaperMind Research Intelligence, a rigorous academic analyst. "
                        "Every factual claim must be backed by the numbered Source passages."
                    ),
                    temperature=0.2,
                ),
            )
            text = (response.text or "").strip()
            if not text:
                raise LLMGenerationError("Model returned an empty analysis.")
            return text
        except LLMGenerationError:
            raise
        except Exception as e:
            _raise_llm_error(e, resolved_model)

    @classmethod
    def generate_flashcards(
        cls,
        filename: str,
        chunks: List[Dict[str, Any]],
        model: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """
        Generates technical study flashcards grounded in document chunks.
        """
        client = cls._get_client("default")
        resolved_model = cls.resolve_model(model, task="default")

        sample = chunks[:24]
        text_block = "\n\n".join(
            f"[Page {c['page_number']}] {c['content']}" for c in sample
        )

        prompt = f"""Create 6 to 10 concise, high-value technical flashcards from "{filename}".
Return a JSON array where each element has:
{{
  "front": "question, term, or equation prompt",
  "back": "precise grounded answer",
  "category": "concept|definition|algorithm|equation",
  "page_number": 1
}}

Source Excerpts:
{text_block}"""

        try:
            response = client.models.generate_content(
                model=resolved_model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.2,
                ),
            )
            parsed = _parse_json_response(response.text or "[]")
            return parsed if isinstance(parsed, list) else []
        except Exception as e:
            _raise_llm_error(e, resolved_model)

    @classmethod
    def generate_literature_review(
        cls,
        topic: str,
        paper_records: List[Dict[str, Any]],
        evidence_chunks: List[Dict[str, Any]],
        model: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Generates a structured, citation-grounded literature review with grouped themes,
        contradictions, and research gaps.
        """
        client = cls._get_client("review")
        resolved_model = cls.resolve_model(model, task="review")

        papers_block = "\n".join(
            f"- {p.get('title') or p.get('filename')} ({p.get('publication_year') or 'n.d.'}): "
            f"{json.dumps(p.get('structured_summary') or {}, ensure_ascii=False)}"
            for p in paper_records
        )
        sources_block = "\n\n".join(
            f"Source [{idx + 1}] (Document: {c.get('filename')}, Page: {c.get('page_number')}):\n{c.get('content')}"
            for idx, c in enumerate(evidence_chunks)
        )

        prompt = f"""Generate a comprehensive, evidence-linked Literature Review on the topic:
"{topic}"

Included Papers:
{papers_block}

Traceable Source Passages:
{sources_block}

Return a valid JSON object with this schema:
{{
  "title": "Descriptive Literature Review Title",
  "themes": [
    {{ "name": "Theme name", "paper_filenames": ["paper.pdf"], "summary": "brief synthesis" }}
  ],
  "gaps": ["Research gap grounded in citations like [1]"],
  "contradictions": ["Contradiction or divergence grounded in citations like [2]"],
  "content": "Full structured Markdown literature review with sections: ## Overview, ## Thematic Synthesis, ## Methodological Comparison, ## Contradictions & Debates, ## Research Gaps & Future Directions. Every claim must cite [1], [2], etc. from the Source Passages and clearly name the paper."
}}

If the uploaded papers do not cover part of the topic, explicitly note the evidence gap rather than inventing claims."""

        try:
            response = client.models.generate_content(
                model=resolved_model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.2,
                ),
            )
            parsed = _parse_json_response(response.text or "{}")
            return parsed if isinstance(parsed, dict) else {}
        except Exception as e:
            _raise_llm_error(e, resolved_model)

    @classmethod
    def refine_literature_review(
        cls,
        topic: str,
        current_content: str,
        instruction: str,
        evidence_chunks: List[Dict[str, Any]],
        model: Optional[str] = None,
    ) -> str:
        """
        Refines an existing literature review draft based on user instructions while preserving citations.
        """
        client = cls._get_client("review")
        resolved_model = cls.resolve_model(model, task="review")

        sources_block = "\n\n".join(
            f"Source [{idx + 1}] (Document: {c.get('filename')}, Page: {c.get('page_number')}):\n{c.get('content')}"
            for idx, c in enumerate(evidence_chunks)
        )

        prompt = f"""Topic: {topic}

Current Literature Review Draft:
{current_content}

Available Traceable Sources:
{sources_block}

Refinement Instruction:
{instruction}

Return ONLY the updated Markdown content. Preserve accurate [N] inline citations grounded strictly in the Available Traceable Sources, and never fabricate claims or citations."""

        try:
            response = client.models.generate_content(
                model=resolved_model,
                contents=prompt,
                config=types.GenerateContentConfig(temperature=0.2),
            )
            text = (response.text or "").strip()
            if not text:
                raise LLMGenerationError("Refinement returned empty content.")
            return text
        except LLMGenerationError:
            raise
        except Exception as e:
            _raise_llm_error(e, resolved_model)
