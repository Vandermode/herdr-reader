import { run, exec, home, setShared, shared } from "herdr";

export async function handleLink({link,source}) {
  const on = source.machine || null;
  let file = link.path;
  const raw = link.raw;
  if (!file && /^file:/i.test(raw)) {
    const parts = /^file:(?:\/\/([^/?#]*))?([^?#]*)/i.exec(raw);
    if (!on && parts[1] && !/^localhost$/i.test(parts[1])) return "pass";
    try { file = decodeURIComponent(parts[2]); } catch { return "pass"; }
  } else if (!file) {
    file = raw.replace(/(?::\d+(?::\d+|-\d+)?|#L\d+(?:-L?\d+)?|#page=\d+)$/i,"");
  }
  if (!file || /[\0-\x1f]/.test(file)) return "pass";
  if (/^(~|\$HOME)\//.test(file)) {
    const base = on ? (await exec("printenv",["HOME"],{on})).stdout.trim() : home();
    if (!base.startsWith("/")) return "pass";
    file = file.replace(/^(~|\$HOME)/,()=>base);
  }
  if (!file.startsWith("/")) {
    if (!source.cwd?.startsWith("/")) return "pass";
    file = source.cwd + "/" + file.replace(/^(?:\.|\$PWD)\//,"");
  }
  const reader = /\.(md|markdown|png|jpe?g|gif|webp|svg|avif|tiff?)$/i.test(file);
  if (!reader && !/\.(pdf|csv|tsv|txt|json|html?)$/i.test(file)) return "pass";
  const page = Number(/#page=(\d{1,7})$/i.exec(raw)?.[1]) || 1;
  if(shared("layout") === "main-powr") {
    setShared("file-preview.current",{file,on,page,tab:source.tab,id:Date.now()});
    run("layout.show",{id:"document-preview"});
  } else {
    run("pane.split",{direction:"right",mod:"file-preview",props:{file,on,page}});
  }
  return "handled";
}
