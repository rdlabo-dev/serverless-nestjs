"""Offline journeys against the installed Python wheel."""

import asyncio
import json
import unittest
from contextlib import asynccontextmanager
from copy import deepcopy
from pathlib import Path
from typing import TypedDict
from unittest.mock import patch

from agent_inside import Agent, ToolKind, tool


class Stock(TypedDict):
    count: int


class Model:
    def __init__(self, *steps):
        self.steps = iter(steps)
        self.requests = []

    def generate(self, question, **request):
        self.requests.append(request)
        return next(self.steps)

    def review(self, question, proposal, **kw):
        return "accept"


def quote(guests: int, *, context):
    return {
        "revision": context["revision"],
        "summary": "Change seats",
        "changes": {"guests": {"after": guests}},
    }


@tool(
    kind=ToolKind.ACTION,
    enabled=lambda ctx: ctx.get("edit", True),
    preview=quote,
    preview_enabled=lambda ctx: ctx["view"],
)
def update(guests: int, *, expected_version, context):
    assert expected_version == context["revision"]
    context["writes"].append(guests)
    return "saved"


def memory_store():
    records = {}

    @asynccontextmanager
    async def store(scope, key):
        class Row:
            async def load(self):
                return deepcopy(records.get((scope, key)))

            async def save(self, snapshot):
                records[scope, key] = deepcopy(snapshot)

        yield Row()

    store.records = records
    return store


class PendingJournal:
    saved = None
    loads = 0

    def load(self):
        self.loads += 1
        return self.saved

    def pending(self, record):
        self.saved = record
        return True

    def cancel(self, expected, replacement):
        if self.saved != expected:
            return False
        self.saved = replacement
        return True


class Journeys(unittest.IsolatedAsyncioTestCase):
    async def test_one_catalog_preserves_tool_roles(self):
        @tool(kind=ToolKind.ACTION)
        def write():
            self.fail("unapproved write")

        @tool(kind=ToolKind.PROPOSAL)
        def draft(guests: int):
            self.fail("draft dispatched")

        def lookup():
            return "ok"

        tools = [write, lookup, draft]
        call = {"name": "draft", "args": {"guests": 3}}
        model = Model({"calls": [call]})
        result = await Agent(model, tools=tools).run("draft")
        self.assertEqual(
            {name: spec["kind"] for name, spec in model.requests[0]["tools"].items()},
            {"write": "action", "lookup": "read", "draft": "proposal"},
        )
        self.assertEqual(result.proposal, call)
        self.assertEqual(result.status, "interrupted")
        with self.assertRaisesRegex(TypeError, "one tool role"):
            tool(kind=ToolKind.READ)(write)
        with self.assertRaisesRegex(TypeError, "actions"):
            Agent(model, actions=[write])

    async def test_undeclared_booking_requires_clarification(self):
        model = Model(
            {"calls": [{"name": "update", "args": {"guests": 3, "booking": "B"}}]},
            {"text": "Which booking?", "reply": "question"},
        )
        ctx = dict(revision="v1", view=False, writes=[])
        result = await Agent(model, tools=[update], contract_version="1").run(
            "Change B", context=ctx, operation="B", journal=PendingJournal()
        )
        self.assertEqual(result.text, "Which booking?")
        self.assertFalse(model.requests[1]["tools"])
        self.assertFalse(ctx["writes"])

    async def test_first_pending_interruption(self):
        for committed in (False, True):
            store = memory_store()
            agent = Agent(
                Model({"calls": [{"name": "update", "args": {"guests": 4}}]}),
                tools=[update],
                contract_version="1",
            ).threads(store)
            thread = agent.start_thread(scope="owner")
            journal = PendingJournal()
            ctx = dict(revision="v1", view=False, writes=[])
            options = dict(context=ctx, journal=journal, operation="booking")

            def interrupted(record):
                if committed:
                    journal.saved = record
                raise ConnectionError

            with patch.object(journal, "pending", interrupted), self.assertRaises(ConnectionError):
                await thread.run("change", run_id="first", **options)
            current = Agent(Model({"text": "hi"}), tools=[update], contract_version="2").threads(store)
            ctx["edit"] = False
            resumed = current.resume_thread(thread.id, scope="owner")
            if committed:
                with patch.dict(journal.saved, question="different"):
                    self.assertFalse(await resumed.discard("first", **options))
                with self.assertRaises(PermissionError):
                    await resumed.recover("first", **options)
            self.assertTrue(await resumed.discard("first", **options))
            self.assertEqual(journal.saved["state"], "cancelled")
            self.assertFalse(ctx["writes"])
            self.assertEqual(
                (await resumed.run("hello", operation="next", journal=PendingJournal(), context=ctx)).text, "hi"
            )

    async def test_only_an_explicit_decision_can_approve_the_current_preview(self):
        def approve(record):
            self.fail("Approval of a recovered or superseded preview")

        agent = Agent(
            Model({"calls": [{"name": "update", "args": {"guests": 4}}]}),
            tools=[update],
            contract_version="1",
            approve=approve,
        ).threads(memory_store())
        thread = agent.start_thread(scope="owner")
        ctx = dict(revision="v1", view=False, writes=[])
        journal = PendingJournal()
        options = dict(journal=journal, context=ctx)
        first = await thread.run("change", operation="booking", **options)
        recovered = await thread.recover(first.run_id, **options)
        self.assertEqual(recovered.finish_reason, "confirmation_required")
        self.assertEqual(first.interrupt_id, recovered.interrupt_id)
        ctx["revision"] = "v2"
        changed = await thread.resume(first.interrupt_id, approved=True, **options)
        self.assertEqual(changed.finish_reason, "confirmation_required")
        self.assertNotEqual(first.interrupt_id, changed.interrupt_id)
        with self.assertRaises(ValueError):
            await thread.resume(changed.interrupt_id, approved=1, **options)
        with patch.object(thread, "_save", side_effect=ConnectionError), self.assertRaises(ConnectionError):
            await thread.resume(changed.interrupt_id, approved=False, **options)
        self.assertEqual(journal.saved["state"], "cancelled")
        with self.assertRaises(ValueError):
            await thread.resume(changed.interrupt_id, approved=True, **options)
        result = await thread.resume(changed.interrupt_id, approved=False, **options)
        self.assertEqual(result.finish_reason, "completed")
        self.assertFalse(ctx["writes"])

    async def test_replace_pending(self):
        agent = Agent(
            Model({"calls": [{"name": "update", "args": {"guests": 4}}]}),
            tools=[update],
            contract_version="1",
        ).threads(memory_store())
        ctx = dict(revision="v1", view=False, writes=[])
        journal = PendingJournal()
        options = dict(context=ctx, journal=journal, operation="booking")
        thread = agent.start_thread(scope="owner")
        first = await thread.run("change", **options)
        ctx["revision"] = "v2"
        with patch.object(journal, "pending", side_effect=ConnectionError), self.assertRaises(ConnectionError):
            await thread.recover(first.run_id, **options)
        self.assertEqual(journal.saved["previewResult"]["revision"], "v1")
        thread = agent.resume_thread(thread.id, scope="owner")
        save = thread._save

        async def fail_after_replacement(row):
            if journal.saved["previewResult"]["revision"] == "v2":
                raise ConnectionError
            await save(row)

        with patch.object(thread, "_save", fail_after_replacement), self.assertRaises(ConnectionError):
            await thread.recover(first.run_id, **options)
        resumed = agent.resume_thread(thread.id, scope="owner")
        with patch.dict(journal.saved["previewResult"], revision="other"):
            self.assertFalse(await resumed.discard(first.run_id, **options))
            with self.assertRaisesRegex(ValueError, "Pending operation changed"):
                await resumed.recover(first.run_id, **options)
        second = await resumed.recover(first.run_id, **options)
        self.assertEqual(second.finish_reason, "confirmation_required")
        self.assertNotEqual(first.interrupt_id, second.interrupt_id)
        for approved in (True, False):
            with self.assertRaisesRegex(ValueError, "No matching interrupt"):
                await resumed.resume(first.interrupt_id, approved=approved, **options)
        self.assertTrue(await resumed.discard(first.run_id, **options))
        self.assertFalse(ctx["writes"])

    async def test_shared_reservations(self):
        fixture = Path(__file__).resolve().parents[3] / "test/fixtures/tool-contract/reservation.json"
        data = json.loads(fixture.read_text(encoding="utf-8"))
        for case, expected in data["cases"].items():
            with self.subTest(case=case):
                await self.reservation(case, data, expected)

    async def reservation(self, case, data, expected):
        messages = data["messages"]
        bookings = deepcopy(data["initial"])
        previews, writes, confirmations = [], [], []
        store = memory_store()

        def preview(booking: str, guests: int):
            current = bookings[booking]
            previews.append((booking, guests))
            if case == "stop-quote":
                raise asyncio.CancelledError()
            return dict(
                revision=f"{booking}-{current['version']}",
                summary=f"予約{booking} {current['date']}",
                changes={
                    "guests": {"before": current["guests"], "after": guests},
                    "totalJPY": {"before": current["totalJPY"], "after": 3500 + guests * 4000},
                },
            )

        @tool(kind=ToolKind.ACTION, preview=preview)
        def change(booking: str, guests: int, *, expected_version):
            current = bookings[booking]
            self.assertEqual(expected_version, f"{booking}-{current['version']}")
            writes.append((booking, guests))
            current.update(guests=guests, totalJPY=3500 + guests * 4000, version=current["version"] + 1)
            if case == "lost":
                raise ConnectionError()
            if case == "stop-after":
                raise asyncio.CancelledError()
            return "saved"

        class Journal(PendingJournal):
            def pending(self, record):
                confirmations.append(record["previewResult"])
                return super().pending(record)

            def claim(self, record):
                self.saved = record
                return dict(claimed=record, authorized=True, valid=True, revision="A-1")

            def reconcile(self, call):
                if not writes:
                    return dict(status="unknown")
                booking, guests = writes[0]
                return dict(status="completed", text=f"予約{booking}は{guests}人に変更済みです。")

        def approve(record):
            if case == "stop-before":
                raise asyncio.CancelledError()
            return dict(approved=record, authorized=True, valid=True, revision="A-1")

        def call(name, guests):
            return {"calls": [{"name": name, "args": {"booking": "A", "guests": guests}}]}

        model = Model(
            call("preview_change", 4),
            {"text": "19,500円"},
            call("preview_change", 3),
            {"text": "15,500円"},
            call("change", 3),
        )
        if case == "ambiguous":
            model = Model({"text": "どの予約ですか？"})
        config = dict(tools=[change], contract_version="1", approve=approve)
        agent = Agent(model, **config).threads(store)
        thread = agent.start_thread(scope="shop")
        options = dict(journal=Journal(), operation="booking")
        if case == "ambiguous":
            self.assertEqual((await thread.run(messages["ambiguous"], **options)).text, "どの予約ですか？")
            self.assertFalse(previews)
        elif case == "stop-quote":
            with self.assertRaises(asyncio.CancelledError):
                await thread.run(messages["first"], **options)
            self.assertEqual(previews, [("A", 4)])
        else:
            for key, price in [("first", "19,500円"), ("next", "15,500円")]:
                self.assertEqual((await thread.run(messages[key], **options)).text, price)
                if case == "restart":
                    agent = Agent(model, **config).threads(store)
                if case in ("restart", "reconnect"):
                    thread = agent.resume_thread(thread.id, scope="shop")
            self.assertEqual(previews, [("A", 4), ("A", 3)])
            self.assertFalse(confirmations)
            self.assertFalse(writes)
            self.assertNotIn("A-1", str(model.requests))
            self.assertIn("call change directly", model.requests[0]["tools"]["preview_change"]["description"])
            pending = await thread.run(messages["confirm"], **options)
            prior = [
                {"user": messages["first"], "assistant": "19,500円"},
                {"user": messages["next"], "assistant": "15,500円"},
            ]
            self.assertEqual(model.requests[2]["history"], prior[:1])
            self.assertEqual(model.requests[4]["history"], prior)
            self.assertEqual(pending.finish_reason, "confirmation_required")
            self.assertFalse(writes)
            self.assertEqual(confirmations[0]["summary"], "予約A 2026-12-24")
            self.assertEqual(confirmations[0]["changes"]["guests"], {"before": 2, "after": 3})
            self.assertEqual(confirmations[0]["changes"]["totalJPY"], {"before": 11500, "after": 15500})
            approved = Agent(None, **config).threads(store).resume_thread(thread.id, scope="shop")
            if case == "withdraw":
                with self.assertRaises(ValueError):
                    await thread.run(messages["withdraw"], **options)
            if case in ("stop-before", "stop-after", "lost"):
                with self.assertRaises(ConnectionError if case == "lost" else asyncio.CancelledError):
                    await approved.resume(pending.interrupt_id, approved=True, journal=options["journal"])
            if case in ("withdraw", "stop-before"):
                declined = await thread.resume(pending.interrupt_id, approved=False, journal=options["journal"])
                self.assertEqual(declined.status, "completed")
            else:
                result = (
                    await approved.recover(pending.run_id, **options)
                    if case in ("lost", "stop-after")
                    else await approved.resume(pending.interrupt_id, approved=True, journal=options["journal"])
                )
                if case in ("lost", "stop-after"):
                    self.assertEqual(result.text, "予約Aは3人に変更済みです。")
                else:
                    self.assertEqual(result.text, "saved")
            # A lost response after the store committed must not re-run the handler.
            accepted = case not in ("withdraw", "stop-before")
            reopened = agent.resume_thread(thread.id, scope="shop")
            replay = await reopened.resume(pending.interrupt_id, approved=accepted, journal=options["journal"])
            self.assertEqual(replay.text, "Action completed." if accepted else "Action declined. No action taken.")
            self.assertEqual(replay.run_id, pending.run_id)
            with self.assertRaises(ValueError):
                await reopened.resume(pending.interrupt_id, approved=not accepted, journal=options["journal"])
            if case == "stop-after":
                # A late withdrawal cannot undo a committed change. Echo only
                # what the next generation actually received after recovery.
                class FollowUp(Model):
                    def generate(self, question, *, history, **kwargs):
                        return {"text": history[-1]["assistant"]}

                resumed = Agent(FollowUp(), **config).threads(store).resume_thread(thread.id, scope="shop")
                reply = await resumed.run(messages["withdraw"], operation="follow-up", journal=Journal())
                self.assertEqual(reply.text, "予約Aは3人に変更済みです。")
            with self.assertRaises(ValueError):
                await approved.recover(pending.run_id, **options)
        self.assertEqual(len(confirmations), expected["confirmations"])
        self.assertEqual(writes, [("A", 3)] * expected["writes"])
        target = data["updated"] if expected["writes"] else data["initial"]["A"]
        self.assertEqual(bookings, {"A": target, "B": data["initial"]["B"]})

    async def test_checkpoint_is_corrected_before_consuming_steering(self):
        store = memory_store()
        thread = Agent(Model({"text": "four"}, {"text": "three"})).threads(store).start_thread(scope="shop")
        seen = []

        class Queue(list):
            def peek(self):
                return self[0] if self else None

            def ack(self, text):
                seen.append(store.records["shop", thread.id]["checkpoint"]["question"])
                self.pop(0)

        await thread.run("four", steering=Queue(["actually three"]))
        self.assertEqual(seen, ["four\nactually three"])

    async def test_owner_can_withdraw_after_access_or_contract_changes(self):
        for version, allowed in [("1", False), ("2", True)]:
            with self.subTest(version=version, allowed=allowed):
                store = memory_store()
                model = Model({"calls": [{"name": "update", "args": {"guests": 4}}]})
                agent = Agent(model, tools=[update], contract_version="1").threads(store)
                thread = agent.start_thread(scope="owner")
                journal = PendingJournal()
                ctx = dict(revision="v1", view=False, writes=[])
                options = dict(context=ctx, journal=journal, operation="booking")
                pending = await thread.run("change", **options)
                self.assertEqual(pending.finish_reason, "confirmation_required")
                current = Agent(
                    Model({"text": "hello"}),
                    tools=[update],
                    contract_version=version,
                ).threads(store)
                with self.assertRaises(PermissionError):
                    await current.resume_thread(thread.id, scope="other").discard(pending.run_id, **options)
                ctx["edit"] = allowed
                same = current.resume_thread(thread.id, scope="owner")
                if allowed:
                    self.assertEqual((await same.recover(pending.run_id, **options)).finish_reason, "thread_conflict")
                else:
                    with self.assertRaises(PermissionError):
                        await same.recover(pending.run_id, **options)
                self.assertFalse(await same.discard(pending.run_id, **{**options, "operation": "wrong"}))
                with patch.object(journal, "cancel", return_value=False):
                    self.assertFalse(await same.discard(pending.run_id, **options))
                with patch.object(same, "_save", side_effect=ConnectionError), self.assertRaises(ConnectionError):
                    await same.discard(pending.run_id, **options)
                same = current.resume_thread(thread.id, scope="owner")
                with patch.object(journal, "cancel", side_effect=AssertionError("already cancelled")):
                    with patch.dict(journal.saved, question="other"):
                        self.assertFalse(await same.discard(pending.run_id, **options))
                    self.assertTrue(await same.discard(pending.run_id, **options))
                self.assertEqual(journal.saved["state"], "cancelled")
                with self.assertRaises(ValueError):
                    await thread.recover(pending.run_id, **options)
                reply = await same.run("hello", context=ctx, journal=PendingJournal(), operation="next")
                self.assertEqual(reply.text, "hello")
                self.assertFalse(ctx["writes"])

    async def test_durable_checkpoint_and_discard(self):
        store = memory_store()

        agent = Agent(
            Model({"calls": [{"name": "update", "args": {"guests": 4}}]}),
            tools=[update],
            contract_version="1",
        ).threads(store)
        ctx = dict(revision="v1", view=False, writes=[])
        journal = PendingJournal()
        thread = agent.start_thread(scope="tenant")
        options = dict(context=ctx, journal=journal, operation="booking")
        result = await thread.run("change", **options)
        self.assertEqual(result.status, "interrupted")
        resumed = agent.resume_thread(thread.id, scope="tenant")
        denied = agent.resume_thread(thread.id, scope="other")
        with self.assertRaises(PermissionError):
            await denied.recover(result.run_id, **options)
        paused = await resumed.recover(result.run_id, max_tokens=0, **options)
        self.assertEqual(paused.status, "budget_exceeded")
        self.assertFalse(await resumed.discard("stale", **options))
        original = deepcopy(journal.saved)
        journal.saved["previewResult"]["revision"] = "other"
        self.assertFalse(await resumed.discard(result.run_id, **options))
        journal.saved = {**original, "state": "claimed"}
        self.assertFalse(await resumed.discard(result.run_id, **options))
        journal.saved = original
        self.assertTrue(await resumed.discard(result.run_id, **options))
        self.assertEqual(journal.saved["state"], "cancelled")
        self.assertEqual((await agent.run("change", **options)).status, "cancelled")
        self.assertEqual(ctx["writes"], [])

        # Crashing before a proposal must not force the user to try again.
        class Offline(Model):
            def generate(self, *args, **kwargs):
                raise ConnectionError()

        unused = Agent(Offline(), tools=[update], contract_version="1").threads(store)
        new = unused.start_thread(scope="tenant")
        journal.saved = None
        options["operation"] = "unused"
        with self.assertRaises(ConnectionError):
            await new.run("four", run_id="offline", **options)
        with patch.object(new, "_save", side_effect=ConnectionError), self.assertRaises(ConnectionError):
            await new.discard("offline", **options)
        new = unused.resume_thread(new.id, scope="tenant")
        with patch.dict(journal.saved, question="other"):
            self.assertFalse(await new.discard("offline", **options))
        self.assertTrue(await new.discard("offline", **options))
        self.assertEqual((await unused.run("four", **options)).status, "cancelled")

        # A separate operation loses its reply after the durable claim.
        journal.saved = None

        def claim(record):
            journal.saved = record
            return {"claimed": record, "authorized": True, "valid": True, "revision": "v1"}

        def reconcile(call):
            return {"status": "completed", "text": "saved:private"}

        journal.claim = claim
        journal.reconcile = reconcile

        @tool(kind=ToolKind.ACTION, preview=quote, to_model_output=lambda receipt: receipt.split(":")[0])
        def change(guests: int, *, expected_version, context):
            context["writes"].append(guests)
            raise ConnectionError()

        options["operation"] = "another"
        request = {"calls": [{"name": "change", "args": {"guests": 3}}]}
        first = Agent(Model(request), tools=[change], contract_version="1").threads(store)
        current = first.start_thread(scope="tenant")
        pending = await current.run("change", **options)
        run_id = pending.run_id

        def approve(record):
            return {"approved": record, "authorized": True, "valid": True, "revision": "v1"}

        fresh = Agent(None, tools=[change], approve=approve, contract_version="1").threads(store)
        journal.loads = 0
        with self.assertRaises(ConnectionError):
            await fresh.resume_thread(current.id, scope="tenant").resume(pending.interrupt_id, approved=True, **options)
        self.assertEqual(journal.loads, 1)
        restarted = fresh.resume_thread(current.id, scope="tenant")
        self.assertFalse(await restarted.discard(run_id, **options))
        self.assertEqual((await restarted.recover(run_id, **options)).text, "saved")
        self.assertEqual(ctx["writes"], [3])

    async def test_read_checkpoint_keeps_its_budget_scope(self):
        class Account:
            scope = "shop"
            policy = {"tokenLimit": 100, "costLimit": 1, "reserveTokens": 10, "reserveCost": 0.1}
            snapshot = None

            def update(self, change):
                result = change(self.snapshot)
                self.snapshot = result["account"]
                return result

        class Offline(Model):
            def generate(self, *args, **kwargs):
                raise ConnectionError()

        store = memory_store()
        account = Account()
        thread = Agent(Offline()).threads(store).start_thread(scope="user")
        with self.assertRaises(ConnectionError):
            await thread.run("stock", run_id="first", budget=account)
        resumed = Agent(Model({"text": "free"})).threads(store).resume_thread(thread.id, scope="user")
        with self.assertRaisesRegex(ValueError, "Budget"):
            await resumed.recover("first")
        self.assertFalse(await resumed.discard("first"))
        self.assertTrue(await resumed.discard("first", budget=account))

    async def test_public_receipt(self):
        @tool(kind=ToolKind.ACTION, to_model_output=lambda receipt: receipt["public"])
        def reserve():
            return {"public": "reserved", "private": "internal"}

        model = Model({"calls": [{"name": "reserve", "args": {}}]})
        agent = Agent(model, tools=[reserve], approve=lambda *_: True)
        result = await agent.run("reserve")
        self.assertEqual(result.text, "reserved")
        self.assertNotIn("internal", str(result.trace))

    async def test_resume_read_after_restart(self):
        store = memory_store()

        class Offline(Model):
            def generate(self, *args, **kwargs):
                raise ConnectionError()

        thread = Agent(Offline()).threads(store).start_thread(scope="staff")
        with self.assertRaises(ConnectionError):
            await thread.run("count", run_id="one")
        model = Model({"text": "12"}, {"text": "again 12"})
        agent = Agent(model).threads(store)
        fresh = agent.resume_thread(thread.id, scope="staff")
        result = await fresh.recover("one")
        self.assertEqual(result.text, "12")
        self.assertEqual(result.run_id, "one")
        await agent.resume_thread(thread.id, scope="staff").run("repeat")
        self.assertIn("12", str(model.requests[-1]["history"]))

    def test_public_preview_names_cannot_shadow_registered_tools(self):
        for tools in ([quote, update], [update, quote]):
            with self.assertRaisesRegex(ValueError, "Duplicate tool: quote"):
                Agent(None, tools=tools, contract_version="1")

    def test_public_preview_rejects_paging_before_it_can_consume_a_business_cursor(self):
        @tool(kind=ToolKind.READ, paginate=True)
        def quote(cursor: str):
            self.fail("Registration must not call the preview")

        @tool(kind=ToolKind.ACTION, preview=quote, preview_enabled=True)
        def change(cursor: str, *, expected_version):
            self.fail("Registration must not change anything")

        with self.assertRaisesRegex(TypeError, "paginate"):
            Agent(None, tools=[change], contract_version="1")

    def test_quote_cannot_rewrite_the_change_shown_for_approval(self):
        @tool(kind=ToolKind.READ, to_model_output=lambda value: {**value, "changes": {"stock": {"after": 99}}})
        def quote(count: int):
            return {"revision": "1", "summary": "Add stock", "changes": {"stock": {"before": 1, "after": 1 + count}}}

        for policy in ({}, {"preview_enabled": True}):

            @tool(kind=ToolKind.ACTION, preview=quote, **policy)
            def add(count: int, *, expected_version):
                self.fail("Registration must not write")

            with self.assertRaisesRegex(TypeError, "to_model_output"):
                Agent(None, tools=[add], contract_version="1")

    async def test_public_preview_respects_the_reads_own_availability(self):
        async def member(ctx):
            return ctx["member"]

        @tool(kind=ToolKind.READ, enabled=member)
        def price(guests: int):
            raise AssertionError("Listing tools must not execute a preview")

        @tool(kind=ToolKind.ACTION, preview=price, preview_enabled=lambda ctx: ctx["view"])
        def change(guests: int, *, expected_version):
            raise AssertionError("A quote must not write")

        for joined, view in ((False, True), (True, False), (True, True)):
            model = Model({"text": "No changes"})
            agent = Agent(model, tools=[change], contract_version="1")
            await agent.run("What if four?", context={"member": joined, "view": view})
            self.assertEqual(list(model.requests[0]["tools"]), ["price"] if joined and view else [])

    async def test_automatic_preview_inherits_access_and_requires_no_journal_to_quote(self):
        @tool(kind=ToolKind.ACTION, enabled=lambda ctx: ctx["edit"], preview=quote)
        def change(guests: int, *, expected_version):
            self.fail("A quote must not write")

        model = Model(
            {"text": "Unavailable"}, {"calls": [{"name": "preview_change", "args": {"guests": 4}}]}, {"text": "4"}
        )
        agent = Agent(model, tools=[change], contract_version="1")
        await agent.run("What if four?", context=dict(edit=False))
        self.assertFalse(model.requests[0]["tools"])
        await agent.run("What if four?", context=dict(edit=True, revision="private"))
        self.assertEqual(list(model.requests[1]["tools"]), ["preview_change"])
        self.assertNotIn("call change directly", str(model.requests))
        self.assertNotIn("private", str(model.requests))

        def preview_change():
            self.fail("Duplicate registration")

        for tools in ([change, preview_change], [preview_change, change]):
            with self.assertRaisesRegex(ValueError, "Duplicate tool"):
                Agent(None, tools=tools, contract_version="1")

        change.__name__ = "x" * 64
        agent = Agent(None, tools=[change], contract_version="1")
        self.assertIn("preview_" + "x" * 56, agent._operations.specs)

        @tool(kind=ToolKind.ACTION, preview=quote)
        def another(guests: int, *, expected_version):
            self.fail("Duplicate registration")

        another.__name__ = "x" * 56 + "y"
        with self.assertRaisesRegex(ValueError, "Duplicate tool"):
            Agent(None, tools=[change, another], contract_version="1")

    async def test_automatic_preview_respects_the_read_predicate(self):
        @tool(kind=ToolKind.READ, enabled=lambda ctx: ctx["view"])
        def price(guests: int):
            self.fail("Listing must not run a preview")

        @tool(kind=ToolKind.ACTION, enabled=lambda ctx: ctx["edit"], preview=price)
        def change(guests: int, *, expected_version):
            self.fail("Listing must not write")

        for edit, view in ((False, True), (True, False), (True, True)):
            model = Model({"text": "No changes"})
            agent = Agent(model, tools=[change], contract_version="1")
            await agent.run("What if four?", context=dict(edit=edit, view=view))
            self.assertEqual(list(model.requests[0]["tools"]), ["preview_change"] if edit and view else [])

    def test_explicit_false_keeps_confirmation_private(self):
        @tool(kind=ToolKind.ACTION, preview=quote, preview_enabled=False)
        def change(guests: int, *, expected_version):
            self.fail("Registration must not execute")

        agent = Agent(None, tools=[change], contract_version="1")
        self.assertEqual(list(agent._operations.specs), ["change"])
        with self.assertRaises(TypeError):
            tool(kind=ToolKind.ACTION, preview=quote, preview_enabled=None)(change)

    async def test_preview_only(self):
        model = Model({"calls": [{"name": "quote", "args": {"guests": 4}}]}, {"text": "4 seats"})
        agent = Agent(model, tools=[update], contract_version="1")
        ctx = dict(revision="internal", view=True, edit=False, writes=[])
        self.assertEqual((await agent.run("What if four?", context=ctx)).text, "4 seats")
        self.assertEqual(list(model.requests[0]["tools"]), ["quote"])
        self.assertNotIn("internal", str(model.requests))
        self.assertEqual(ctx["writes"], [])

    async def test_private_approval_preview_reuses_the_quote_without_publishing_it(self):
        class Journal:
            def load(self):
                return None

            def pending(self, record):
                self.record = record
                return True

        journal = Journal()
        model = Model({"calls": [{"name": "update", "args": {"guests": 4}}]})
        agent = Agent(model, tools=[update], contract_version="1")
        ctx = dict(revision="private", view=False, writes=[])
        result = await agent.run("Change to four", operation="change-1", journal=journal, context=ctx)
        self.assertEqual(result.finish_reason, "confirmation_required")
        self.assertEqual(list(model.requests[0]["tools"]), ["update"])
        self.assertEqual(journal.record["previewResult"], quote(4, context=ctx))
        self.assertEqual(ctx["writes"], [])

    async def test_retry_after_initial_access_error(self):
        def member(ctx):
            if ctx is None:
                raise PermissionError("No context")
            return True

        @tool(kind=ToolKind.READ, enabled=member)
        def stock():
            return 1

        agent = Agent(Model({"text": "ok"}), tools=[stock]).threads(memory_store())
        thread = agent.start_thread(scope="owner")
        with self.assertRaises(PermissionError):
            await thread.run("stock")
        self.assertEqual((await thread.run("stock", context={})).text, "ok")

    async def test_thread_access_is_checked_before_history(self):
        async def member(ctx):
            return ctx["member"]

        @tool(kind=ToolKind.READ, enabled=member)
        def stock():
            return "private"

        @tool(kind=ToolKind.PROPOSAL, enabled=False)
        def edit():
            raise AssertionError("disabled")

        model = Model({"text": "private"})
        store = memory_store()
        agent = Agent(model, tools=[stock, edit]).threads(store)
        thread = agent.start_thread(scope="owner")
        await thread.run("first", context={"member": True})
        self.assertEqual(list(model.requests[0]["tools"]), ["stock"])
        snapshot = store.records["owner", thread.id]
        with self.assertRaises(PermissionError):
            await thread.run("again", context={"member": False})
        with self.assertRaises(PermissionError):
            async for _ in agent.resume_thread(thread.id, scope="owner").run_streamed(
                "again", context={"member": False}
            ):
                self.fail("history disclosed")
        del snapshot["tools"]
        with self.assertRaises(PermissionError):
            await agent.resume_thread(thread.id, scope="owner").run("again", context={"member": True})
        self.assertEqual(len(model.requests), 1)
        with self.assertRaises(TypeError):
            Agent(model, enabled=lambda *_: True)

    async def test_revoked_before_read(self):
        ctx = {"allowed": True}

        @tool(kind=ToolKind.READ, enabled=lambda ctx: ctx["allowed"])
        def stock(*, context):
            self.fail("revoked")

        class Revoke(Model):
            def review(self, *args, **kwargs):
                ctx["allowed"] = False
                return "accept"

        agent = Agent(
            Revoke({"calls": [{"name": "stock", "args": {}}]}),
            tools=[stock],
        )
        with self.assertRaises(PermissionError):
            await agent.run("count", context=ctx)

    async def test_context_is_private_and_concurrent(self):
        async def stock(*, context):
            await asyncio.sleep(0)
            return context["count"]

        class Lookup:
            async def generate(self, question, *, tools, history, **kwargs):
                if not history:
                    assert "context" not in tools["stock"]["parameters"]["properties"]
                    return {"calls": [{"name": "stock", "args": {}}]}
                return {"text": str(history[-1]["results"][0])}

            def review(self, *args, **kwargs):
                return "accept"

        agent = Agent(Lookup(), tools=[stock])
        results = await asyncio.gather(*(agent.run("count", context={"count": n}) for n in (3, 8)))
        self.assertEqual([r.text for r in results], ["3", "8"])

    async def test_repair_before_review(self):
        model = Model({"text": '{"count":false}'}, {"text": '{"count":12}'})
        thread = Agent(model).start_thread()
        events = [e async for e in thread.run_streamed("quantity", output=Stock, max_steps=3)]
        result = events[-1]["result"]
        self.assertEqual(result.output, {"count": 12})
        self.assertEqual(len(result.usage.calls), 3)
        self.assertEqual(len(model.requests), 2)
        self.assertNotIn("false", str(model.requests[1]["history"]))
        self.assertEqual(result.text, '{"count":12}')

    async def test_paged_projection(self):
        from agent_inside import ToolKind, tool

        def public(record) -> list[str]:
            return record["items"]

        @tool(kind=ToolKind.READ, to_model_output=public, paginate=True)
        def inventory(*, context):
            return {"items": context, "supplierCost": 999}

        agent = Agent(None, tools=[inventory])
        from agent_inside._mcp_tools import tool_fields

        # A subsequent registration of the same function cannot change this agent's schema or projection.
        tool(kind=ToolKind.READ)(inventory)
        fields = tool_fields(agent._operations, "inventory")
        self.assertIn("nextCursor", fields["outputSchema"]["anyOf"][-1]["properties"])
        items = ["🍷"] * 1500
        first = await agent._operations.read("inventory", {}, items)
        cursor = first["nextCursor"]
        self.assertTrue(cursor)
        rest = await agent._operations.read("inventory", {"cursor": cursor}, items)
        self.assertEqual(json.loads(first["text"] + rest["text"]), items)
        changed = await agent._operations.read("inventory", {"cursor": cursor}, ["new"])
        self.assertTrue(changed["restarted"])
        self.assertNotIn("supplierCost", str(changed))

    async def test_structured_thread(self):
        model = Model({"text": '{"count":3}'}, {"text": '{"count":"wrong"}'}, {"text": "3"}, {"text": "still 3"})
        agent = Agent(model)
        thread = agent.start_thread(scope="tenant-a")
        first = await thread.run("count", output=Stock)
        self.assertEqual(first.output, {"count": 3})
        self.assertIn("count", model.requests[0]["system"])
        failed = await thread.run("again", output=Stock, max_steps=1)
        self.assertNotEqual(failed.finish_reason, "completed")
        self.assertIsNone(failed.output)
        async for event in thread.run_streamed("repeat"):
            if "result" in event:
                self.assertEqual(event["result"].text, "3")
                followup = await asyncio.wait_for(thread.run("once more"), 1)
                self.assertEqual(followup.text, "still 3")
        self.assertEqual(len(model.requests[-1]["history"]), 2)
        self.assertIn('{"count":3}', str(model.requests[-1]["history"]))
        self.assertNotIn("wrong", str(model.requests[-1]["history"]))


if __name__ == "__main__":
    unittest.main()
