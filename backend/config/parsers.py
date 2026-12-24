"""Parsers da API. O JSON muito aninhado vira `parse_error`, não 500 (P-22)."""

from collections.abc import Mapping
from typing import IO, Any, override

from rest_framework.exceptions import ParseError
from rest_framework.parsers import JSONParser as DRFJSONParser


class JSONParser(DRFJSONParser):
    """O `json.load` do DRF não pega `RecursionError`; aqui ele vira erro de parse."""

    @override
    def parse(
        self,
        stream: IO[Any],
        media_type: str | None = None,
        parser_context: Mapping[str, Any] | None = None,
    ) -> Any:
        try:
            return super().parse(stream, media_type, parser_context)
        except RecursionError as error:
            raise ParseError("JSON parse error - deeply nested", code="invalid_request") from error
