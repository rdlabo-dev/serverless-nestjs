"""Read the SDK contract without importing native code or optional providers."""

import ast
import sys
from pathlib import Path

operations = set()

root = Path("sdk/python/agent_inside")
definitions = (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)


def resolve(body, name):
    for node in body:
        if isinstance(node, definitions) and node.name == name:
            return node
        if isinstance(node, ast.ImportFrom) and node.level == 1 and node.module:
            for item in node.names:
                if (item.asname or item.name) == name:
                    return resolve(ast.parse((root / f"{node.module}.py").read_text()).body, item.name)
    raise ValueError(f"Cannot resolve public API {name}")


def describe(name, node, owner=None):
    indent = "  " if owner else ""
    if module == "agent_inside" and (
        owner in ("Agent", "Thread")
        or (not owner and (name in ("Agent", "ToolKind") or not isinstance(node, ast.ClassDef)))
    ):
        operations.add(f"{owner}.{name}" if owner else name)
    doc = (ast.get_docstring(node) or "").strip()
    if not doc:
        raise ValueError(f"Missing docstring for {module}.{name}")
    print(f"{indent}- `{name}` {' '.join(doc.split())}")
    if isinstance(node, ast.ClassDef):
        for member in node.body:
            if name == "ToolKind" and isinstance(member, ast.Assign):
                operations.add(f"ToolKind.{member.targets[0].id}={ast.literal_eval(member.value)}")
            if isinstance(member, definitions) and not member.name.startswith("_"):
                describe(member.name, member, name)
            if isinstance(member, ast.ImportFrom):
                for item in member.names:
                    method = item.asname or item.name
                    if not method.startswith("_"):
                        describe(method, resolve(node.body, method), name)


for path in sorted(root.rglob("*.py")):
    if path.parent != root:
        if not path.relative_to(root).parts[0].startswith("_"):
            raise ValueError(f"Add public subpackage support before exporting {path}")
        continue
    module = "agent_inside"
    if path.stem != "__init__":
        if path.stem.startswith("_"):
            continue
        module += "." + path.stem
    body = ast.parse(path.read_text()).body
    exports = None
    for node in body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "__all__" for t in node.targets):
            exports = ast.literal_eval(node.value)
    if not exports or len(set(exports)) != len(exports):
        raise ValueError(f"Declare unique public names in {module}.__all__")
    for node in body:
        if isinstance(node, definitions) and not node.name.startswith("_") and node.name not in exports:
            raise ValueError(f"Declare {module}.{node.name} in __all__ or make it private")
    print(f"## {module}\n")
    for name in sorted(exports):
        describe(name, resolve(body, name))
    print()

if sys.argv[1:]:
    expected = set(sys.argv[1:])
    if expected != operations:
        raise ValueError(
            f"SDK mismatch. Missing in Python {sorted(expected - operations)}, extra {sorted(operations - expected)}"
        )
