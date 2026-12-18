"""Check the SDK source, including package imports, without loading the native extension."""

from graphlib import CycleError, TopologicalSorter

import grimp

graph = grimp.build_graph("agent_inside", cache_dir=None)
dependencies = TopologicalSorter()
for module in sorted(graph.modules):
    dependencies.add(module, *sorted(graph.find_modules_directly_imported_by(module)))

try:
    dependencies.prepare()
except CycleError as error:
    raise SystemExit("Circular import: " + " -> ".join(reversed(error.args[1]))) from None
