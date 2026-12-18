export async function mount(py, core, read) {
  const pkg = 'agent_inside';
  py.FS.mkdir(pkg);
  py.registerJsModule('turn_wasm', core);
  const sources = ['__init__', '_thread', '_http', '_mcp_tools'].map(name => [
    pkg + '/' + name + '.py',
    pkg + '/' + name + '.py',
  ]);
  sources.push(['python/_turn.py', pkg + '/_turn.py']);
  for (const name of ['stock', 'tables', 'shared', 'walkthrough'])
    sources.push(['examples/' + name + '.py', name + '.py']);
  await Promise.all(sources.map(async ([url, path]) => py.FS.writeFile(path, await read(url))));
  py.runPython(await read('python/session.py'));
}
