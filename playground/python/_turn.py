"""Adapt the shared Rust WASM exports to the SDK's native calling convention."""

import turn_wasm as wasm

chat_previews = wasm.chat_previews
page_result = wasm.page_result
resume_decision = wasm.resume_decision


def accepts_arguments(schema, arguments, *, output=False):
    return wasm.accepts_arguments(schema, arguments, output)


class Turn:
    @staticmethod
    def configured(limits, catalog):
        turn = wasm.Turn.configured(limits, catalog)
        turn.can_classify = turn.canClassify
        return turn

    @staticmethod
    def failure_reason(data):
        return wasm.Turn.failure_reason(data)

    @staticmethod
    def public_preview(data):
        value = wasm.Turn.public_preview(data)
        if not value:
            raise ValueError("invalid preview")
        return value
