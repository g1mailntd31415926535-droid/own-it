"""Replaceable LLM layer: providers (Gemini free tier, Ollama local), a prioritised rate-limited scheduler,
validated schemas, and task functions used by the Knowledge Acquisition / Mastery modules.

The speech engine never depends on this package; if every provider is down, transcription keeps working."""
