"""Build the Python index with Griffe without loading native code or optional providers."""

import sys
from ast import literal_eval

import griffe

package = griffe.load("agent_inside", search_paths=["sdk/python"], allow_inspection=False)
operations = set()


def describe(item, *, method=False):
    heading = "####" if method else "###"
    doc = item.docstring
    if not doc or not doc.value.strip():
        raise ValueError(f"Missing docstring for {item.path}")
    print(f"{heading} `{item.name}`\n")
    if item.is_function or (item.is_class and "__init__" in item.members):
        print(f"```python\n{item.signature()}\n```\n")
    print(doc.value.strip(), "\n", sep="")


for module in [package, *sorted(package.modules.values(), key=lambda m: m.name)]:
    if module.name.startswith("_"):
        continue
    if module is not package and module.modules:
        raise ValueError(f"Add public subpackage support before exporting {module.path}")
    exports = module.exports
    if not exports or len(set(exports)) != len(exports):
        raise ValueError(f"Declare unique public names in {module.path}.__all__")
    for name, item in module.members.items():
        if (
            not name.startswith("_")
            and not item.is_alias
            and (item.is_class or item.is_function)
            and name not in exports
        ):
            raise ValueError(f"Declare {item.path} in __all__ or make it private")
    print(f"## {module.path}\n")
    for name in sorted(exports):
        item = module[name]
        describe(item)
        if module is package and (item.is_function or name in ("Agent", "ToolKind")):
            operations.add(name)
        if not item.is_class:
            continue
        for key, member in item.members.items():
            if key.startswith("_"):
                continue
            if name == "ToolKind" and member.is_attribute:
                operations.add(f"ToolKind.{key}={literal_eval(str(member.value))}")
            if member.is_function or member.has_labels("property"):
                describe(member, method=True)
                if module is package and name in ("Agent", "Thread"):
                    operations.add(f"{name}.{key}")

if sys.argv[1:]:
    expected = set(sys.argv[1:])
    if expected != operations:
        raise ValueError(
            f"SDK mismatch. Missing in Python {sorted(expected - operations)}, extra {sorted(operations - expected)}"
        )
