import { run, exec, home, terminalRows, setShared, shared } from "herdr";

export async function handleLink({link,source}) {
  const on = source.machine || null;
  let file = link.path;
  const raw = link.raw.replace(/^(vscode|vscode-insiders|cursor|windsurf):\/\/file\//i,"file:///");
  const cite = /(?::|#L)(\d{1,8})(?:-L?(\d{1,8})|:\d+)?$/i.exec(raw);
  const line = Number(cite?.[1] || link.line) || 0;
  const end = Math.max(line,Number(cite?.[2]) || 0);
  if (!file && /^file:/i.test(raw)) {
    const parts = /^file:(?:\/\/([^/?#]*))?([^?#]*)/i.exec(raw);
    if (!on && parts[1] && !/^localhost$/i.test(parts[1])) return "pass";
    try { file = decodeURIComponent(parts[2].replace(/:\d+(?::\d+|-\d+)?$/,"")); } catch { return "pass"; }
  } else if (!file) {
    file = raw.replace(/(?::\d+(?::\d+|-\d+)?|#L\d+(?:-L?\d+)?|#page=\d+)$/i,"");
  }
  if (!file || /[\0-\x1f]/.test(file)) return "pass";
  // Repair only unique, soft-wrapped terminal paths. Never scan unrelated directories.
  if (!file.startsWith("/") && source.terminal && typeof terminalRows==="function" && !/\s/.test(file)) {
    const n=terminalRows(source.terminal,0,0)?.total||0;
    const rows=terminalRows(source.terminal,Math.max(0,n-120),120)?.rows||[];
    const paths=new Set();
    for(let i=1;i<rows.length;i++) {
      if(!rows[i-1].wrapped) continue;
      const a=rows[i-1].cells.map(c=>c.text).join("").trimEnd().match(/(?:^|[\s"'(])((?:\/|\.{1,2}\/|~\/)[^\s"'<>]*)$/)?.[1];
      const b=rows[i].cells.map(c=>c.text).join("");
      if(a && b.startsWith(file) && !/[\x00-\x1f]/.test(a))paths.add(a+file);
    }
    if(paths.size===1)file=[...paths][0];
  }
  const relative=!file.startsWith("/") && !/^(~|\$HOME)\//.test(file);
  if (/^(~|\$HOME)\//.test(file)) {
    const base = on ? (await exec("printenv",["HOME"],{on})).stdout.trim() : home();
    if (!base.startsWith("/")) return "pass";
    file = file.replace(/^(~|\$HOME)/,()=>base);
  }
  if (!file.startsWith("/")) {
    if (!source.cwd?.startsWith("/")) return "pass";
    file = source.cwd + "/" + file.replace(/^(?:\.|\$PWD)\//,"");
  }
  if (relative && source.terminal && !raw.includes("..") && !file.includes("/../")) {
    const script=[
      "import os,sys",
      "root,path=sys.argv[1:]",
      "if os.path.exists(path):sys.exit()",
      "rel=os.path.relpath(path,root)",
      "found=[]",
      "for i,(base,dirs,files) in enumerate(os.walk(root)):",
      " if i>=180:sys.exit()",
      " dirs[:]=[d for d in dirs if not d.startswith('.') and d not in ('node_modules','venv','target') and os.path.relpath(base,root).count('/')<3]",
      " if os.path.basename(path) in files:",
      "  p=os.path.join(base,os.path.basename(path))",
      "  if p.endswith('/'+rel) and not os.path.islink(p):found.append(p)",
      "if len(found)==1:print(found[0])"
    ].join("\n");
    if(source.cwd!=="/")try{
      const match=await exec("python3",["-I","-c",script,source.cwd,file],{on,timeout:2000});
      const path=match.stdout.replace(/\r?\n$/,"");
      if(match.code===0 && path.startsWith(source.cwd+"/") && !/[\0-\x1f]/.test(path))file=path;
    }catch{}
  }
  const reader = /\.(md|markdown|png|jpe?g|gif|webp|svg|avif|tiff?)$/i.test(file);
  if (!reader && !/\.(pdf|csv|tsv|txt|json|html?|py|pyi|pyx|sh|bash|zsh|slurm|sbatch|pbs|c|h|cc|cpp|cxx|hh|hpp|cu|cuh|rs|go|java|kt|scala|swift|js|mjs|cjs|jsx|ts|tsx|mts|cts|jsonc|ya?ml|toml|ini|cfg|conf|lua|rb|pl|php|r|jl|m|sql|tex|bib|sty|cls|css|scss|xml|vue|svelte|proto|cmake|mk|diff|patch|log|out|err|ipynb|ps1|f90|dart|zig|mdx)$/i.test(file)) return "pass";
  const page = Number(/#page=(\d{1,7})$/i.exec(raw)?.[1]) || 1;
  if(shared("layout") === "main-powr") {
    setShared("file-preview.current",{file,on,page,line,end,tab:source.tab,id:Date.now()});
    run("layout.show",{id:"document-preview"});
  } else {
    run("pane.split",{direction:"right",mod:"file-preview",props:{file,on,page,line,end}});
  }
  return "handled";
}
