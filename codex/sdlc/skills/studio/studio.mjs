import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {pathToFileURL} from 'node:url'

const home=os.homedir()
const local=path.resolve(import.meta.dirname,'../../../..')
const roots=process.env.ACX_STUDIO_HOME?[process.env.ACX_STUDIO_HOME]:[
  path.join(home,'.local/share/acx-studio/8.0.0'),
  ...(['plugins','codex'].includes(path.basename(path.resolve(import.meta.dirname,'../../..')))?[local]:[]),
  path.join(home,'.codex/.tmp/marketplaces/acx-studio'),
  path.join(home,'.claude/plugins/marketplaces/acx-studio'),
  path.join(home,'.local/share/acx-studio/7.0.0')
]
export async function start(args,options) {
  const root=roots.find(p=>path.isAbsolute(p)&&fs.existsSync(path.join(p,'apps/studio/launch.mjs'))&&
    fs.existsSync(path.join(p,'apps/studio/dist/index.html')))
  if(!root) throw Error('빌드된 ACX Studio가 필요합니다. 배포 폴더를 ACX_STUDIO_HOME에 지정하거나 소스의 apps/studio에서 npm ci --ignore-scripts와 npm run build를 실행하세요.')
  const {launch}=await import(pathToFileURL(path.join(root,'apps/studio/launch.mjs')).href)
  return launch(args,options)
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  start(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result))).catch(e=>{console.error(e.message);process.exitCode=1})
