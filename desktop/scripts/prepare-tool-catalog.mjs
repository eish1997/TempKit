import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const [directory,sequenceText]=process.argv.slice(2),sequence=Number(sequenceText);
if(!path.isAbsolute(directory)||!Number.isSafeInteger(sequence)||sequence<1)throw Error('Absolute output and positive sequence required');
const catalog=JSON.parse(fs.readFileSync(path.join(directory,'official-tools.json'),'utf8'));
const descriptions=JSON.parse(fs.readFileSync(new URL('../src-tauri/tool-descriptions.json',import.meta.url),'utf8'));
const packages=catalog.map(approved=>{
  const file=fs.readdirSync(directory).find(name=>name===`${approved.id}-${approved.version}-${approved.sha256.slice(0,12)}.qgtool`);
  const bytes=fs.readFileSync(path.join(directory,file));
  if(createHash('sha256').update(bytes).digest('hex')!==approved.sha256)throw Error('Package hash mismatch');
  return {approved,minHostVersion:'0.1.5',url:`https://github.com/eish1997/TempKit-Tools/releases/download/catalog-${sequence}/${file}`,bytes:bytes.length,
    description:descriptions[approved.id]};
});
fs.writeFileSync(path.join(directory,'catalog.payload.json'),JSON.stringify({schema:1,repository:'eish1997/TempKit-Tools',sequence,packages}),{flag:'wx'});
fs.writeFileSync(path.join(directory,'README.md'),`# TempKit 官方工具库

在 TempKit 0.1.5 或更新版本中打开「设置 → 工具」即可查看、下载和安装官方便签与画笔。
更新已启用工具前，先停用并完成保存；画笔有临时标注时需确认清除。卸载保留便签内容和用户偏好。
Arke 属于独立外部程序，由其上游维护更新。

本仓库 Release 的 catalog.json 是版本化签名目录。工具包以 .qgtool 独立分发，主程序验证目录签名、来源、大小、完整性和宿主权限后才安装。
仓库仅分发官方工具，不接收任意第三方可执行代码。原生能力升级仍可能要求更新 TempKit。

维护流程：从主仓库已审核源码运行 build-official-tools.mjs --online，prepare-tool-catalog.mjs，使用本机发布密钥签名 catalog.payload.json，再运行 seal-tool-catalog.mjs。
先上传完整草稿 Release（catalog-${sequence}），核对目录与包 SHA 后公开。后续目录序号递增，同版本内容不得重写，保留旧发布包与许可证。
私钥不进入此仓库或发布物。
`,{flag:'wx'});
