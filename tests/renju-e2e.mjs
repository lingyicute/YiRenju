/* YiRenju 端到端测试（需一次性环境准备）：
   1) 启动静态服务：在仓库根目录 python3 -m http.server 8600
   2) 安装依赖：npm i --no-save playwright-core && npx playwright-core install chromium-headless-shell
      （--no-save：不把依赖写进 package.json；无头壳浏览器已够用，不必再装 @playwright/browser-chromium）
      （也可以 npx playwright-core install chromium 全量浏览器，脚本会自动发现）
   运行: node tests/renju-e2e.mjs   (在仓库根目录下) */
import {chromium} from 'playwright-core';
import {existsSync,readdirSync} from 'fs';
const pageName='index.html';
if(!existsSync(new URL('../'+pageName,import.meta.url))){console.error('找不到 index.html（请在仓库根目录下运行）');process.exit(2);}
/* 自动发现本机已安装的无头浏览器；找不到则交给 playwright 默认解析 */
function findExe(){
  /* 官方 Playwright 容器把浏览器预装在 /ms-playwright，并通过
     PLAYWRIGHT_BROWSERS_PATH 暴露；本地开发则缓存在 ~/.cache/ms-playwright。 */
  const dirs=[process.env.PLAYWRIGHT_BROWSERS_PATH,
              process.env.HOME+'/.cache/ms-playwright'].filter(Boolean);
  for(const dir of dirs){
    try{
      for(const d of readdirSync(dir)){
        if(d.startsWith('chromium_headless_shell-')){
          const p=dir+'/'+d+'/chrome-headless-shell-linux64/chrome-headless-shell';
          if(existsSync(p))return p;
        }
      }
    }catch(e){}
  }
  return null;
}
const exe=findExe();
let pass=0,fail=0;
const ok=(name,cond,extra='')=>{cond?pass++:fail++;console.log((cond?'PASS':'FAIL')+' '+name+(cond?'':(extra?'  '+extra:'')));};
const browser = exe?await chromium.launch({executablePath:exe,args:['--no-sandbox']}):await chromium.launch({args:['--no-sandbox']});
const page = await browser.newPage({viewport:{width:1280,height:900}});
page.on('pageerror',e=>{fail++;console.log('FAIL pageerror:',e.message);});
await page.goto('http://localhost:8600/'+pageName,{waitUntil:'load'});
await page.waitForTimeout(300);

/* 1. 品牌 */
ok('title 含 YiRenju',(await page.title()).includes('YiRenju'),await page.title());
ok('brand-name=YiRenju',(await page.textContent('.brand-name')).trim()==='YiRenju');
ok('h1=五子棋 · 连珠',(await page.textContent('h1')).includes('五子棋 · 连珠'),await page.textContent('h1'));
ok('subtitle 无连珠规则小字',!(await page.textContent('#subtitle')).includes('连珠规则'));
ok('菜单首项=什么是连珠？',(await page.textContent('.menu .menu-item')).includes('什么是连珠'));
/* 音效开关：默认开、点击切换、状态持久化、图标联动 */
ok('音效菜单项默认开',(await page.textContent('#soundText')).includes('开'),await page.textContent('#soundText'));
await page.evaluate(()=>document.querySelector('[data-act="sound"]').click());
ok('音效切到关',(await page.textContent('#soundText')).includes('关'));
ok('音效图标联动(关显示×版)',await page.evaluate(()=>document.getElementById('icSoundOff').style.display!=='none'&&document.getElementById('icSoundOn').style.display==='none'));
ok('音效状态持久化到 settings',await page.evaluate(()=>JSON.parse(localStorage.getItem('yirenju.settings')).sound===false));
await page.evaluate(()=>document.querySelector('[data-act="sound"]').click());
ok('音效切回开',(await page.textContent('#soundText')).includes('开'));

async function clickCell(x,y){
  const pt=await page.evaluate(([x,y])=>{
    const G=geom(),rect=document.getElementById('board').getBoundingClientRect();
    return {px:rect.left+G.m+x*G.g,py:rect.top+G.m+y*G.g};
  },[x,y]);
  await page.mouse.click(pt.px,pt.py);
  await page.waitForTimeout(80);
}
const histLen=()=>page.evaluate(()=>history.length);
const dlgText=async()=>(await page.$eval('#dialog',el=>el.textContent).catch(()=>''))||'';

/* 控件获得焦点时保留 Space 的原生激活；游戏快捷键仅在棋盘/页面焦点时接管。 */
await page.evaluate(()=>{setMode('pvp');newGame();placeAt(7,7,turn);placeAt(8,8,turn);});
await page.locator('#btnUndo').focus();
await page.keyboard.press('Space');
await page.waitForTimeout(80);
ok('Space 在悔棋按钮上触发原生悔棋',(await histLen())===1,'len='+(await histLen()));
/* 鼠标点过按钮后焦点留在按钮上：Z / R 仍是全局快捷键，不能因此失效 */
await page.keyboard.press('z');
await page.waitForTimeout(80);
ok('悔棋按钮获焦时 Z 仍可悔棋',(await histLen())===0,'len='+(await histLen()));
await page.evaluate(()=>placeAt(7,7,turn));
await page.locator('#btnRestart').focus();
await page.keyboard.press('r');
await page.waitForTimeout(80);
ok('重开按钮获焦时 R 仍可重开',(await histLen())===0&&await page.evaluate(()=>!over),'len='+(await histLen()));
await page.evaluate(()=>newGame());
await page.locator('#btnMenu').click();
await page.locator('.menu-item[data-act="help"]').focus();
await page.keyboard.press('Space');
await page.waitForTimeout(80);
ok('Space 在菜单项上打开规则对话框而不落子',(await histLen())===0&&(await dlgText()).includes('规则说明'));
await page.keyboard.press('Escape');
await page.evaluate(()=>{closeDialog();setMenuOpen(false);cursor={x:7,y:7};kbdCursor=false;newGame();});
await page.locator('#board').focus();
await page.keyboard.press('ArrowRight');
ok('棋盘可聚焦且方向键移动光标',await page.evaluate(()=>cursor.x===8&&cursor.y===7&&kbdCursor));
await page.evaluate(()=>{setMode('ai-easy');newGame();});

/* P0 回归：执白 + 存档停在人类回合时刷新页面，恢复后不得冻结（aiThinking 不得卡死） */
await page.evaluate(()=>{
  history.length=0; /* 阻止 visibilitychange/pagehide 在 reload 时用内存对局覆盖刚写入的存档 */
  localStorage.setItem('yirenju.settings',JSON.stringify({side:'W',mode:'ai-easy'}));
  localStorage.setItem('yirenju.session',JSON.stringify({mode:'ai-easy',over:false,side:'W',elapsed:0,
    moves:[{x:7,y:7},{x:8,y:8},{x:7,y:9}]}));
});
await page.reload();await page.waitForTimeout(250);
ok('P0 恢复后不残留卡死思考态',await page.evaluate(()=>aiThinking===false&&history.length===3&&turn===2),
  'st='+await page.evaluate(()=>({a:aiThinking,h:history.length,t:turn})));
await clickCell(10,10);await page.waitForTimeout(120);
ok('P0 恢复后点击落子不被吞',(await histLen())>=4,'len='+(await histLen()));

/* P1 回归：畸形存档必须整档作废并可用（越界坐标 / 重复落点两种） */
for(const bad of [[{x:99,y:-3}],[{x:5,y:5},{x:5,y:5}]]){
  await page.evaluate(b=>{
    history.length=0; /* 同上：否则 reload 触发的 saveSession 会把内存对局（含 side）回写覆盖 */
    localStorage.setItem('yirenju.settings',JSON.stringify({side:'B',mode:'pvp'}));
    localStorage.setItem('yirenju.session',JSON.stringify({mode:'pvp',over:false,moves:b}));
  },bad);
  await page.reload();await page.waitForTimeout(250);
  ok('P1 畸形存档后页面可用 '+JSON.stringify(bad[0]),await page.evaluate(()=>{
    setMode('pvp');newGame();placeAt(7,7,turn);return history.length===1;
  }));
}
await page.evaluate(()=>{history.length=0;localStorage.clear();}); /* 先断回写源再清，否则清了也白清 */
await page.reload();await page.waitForTimeout(250);
await page.evaluate(()=>{setMode('ai-easy');newGame();});

/* 1.5 无障碍状态播报（canvas 无原生语义，靠 aria-live 区域逐手播报） */
ok('存在 role=status 的 aria-live 区域',await page.evaluate(()=>{
  const e=document.getElementById('a11yStatus');
  return !!e&&e.getAttribute('role')==='status'&&e.getAttribute('aria-live')==='polite'&&e.classList.contains('sr-only');
}));
ok('canvas 有 aria-describedby',await page.evaluate(()=>{
  const c=document.getElementById('board'),d=document.getElementById(c.getAttribute('aria-describedby'));
  return !!d&&d.textContent.includes('禁手');
}));
await page.evaluate(()=>{setMode('pvp');newGame();});
await page.waitForTimeout(100);
ok('新局有语音播报',((await page.$eval('#a11yStatus',e=>e.textContent))||'').includes('新的一局'));
await clickCell(7,7);await page.waitForTimeout(120);
const ann=await page.$eval('#a11yStatus',e=>e.textContent);
ok('落子播报含坐标 H8 与手数',ann.includes('H8')&&ann.includes('第 1 手'),ann);
await page.locator('#btnUndo').click();await page.waitForTimeout(120);
ok('悔棋有语音播报',((await page.$eval('#a11yStatus',e=>e.textContent))||'').includes('悔棋'));

/* 1.6 光标 / 坐标 / 合并播报（等 live 区文本，避免和 announce 的 30ms 定时器抢跑） */
const waitAnn=t=>page.waitForFunction(
  x=>document.getElementById('a11yStatus').textContent.includes(x),t,{timeout:3000});
await page.evaluate(()=>{setMode('pvp');newGame();});
await page.locator('#board').focus();
await page.evaluate(()=>{cursor={x:7,y:7};kbdCursor=false;});
await page.keyboard.press('ArrowRight');
await waitAnn('光标');
ok('方向键移动光标有播报',(await page.$eval('#a11yStatus',e=>e.textContent)).includes('光标 I8'));
ok('列字母为 RIF 记谱的 A–O（不跳过 I）',await page.evaluate(()=>{
  const o=[];for(let x=0;x<15;x++)o.push(coordLabel(x,0)[0]);return o.join('')==='ABCDEFGHIJKLMNO';
}));
await page.evaluate(()=>{setMode('pvp');newGame();placeAt(0,14,turn);});
await waitAnn('A1');
ok('左下角播报 A1（行号自底部起算）',(await page.$eval('#a11yStatus',e=>e.textContent)).includes('A1'));
await page.evaluate(()=>placeAt(14,0,turn));
await waitAnn('O15');
ok('右上角播报 O15',(await page.$eval('#a11yStatus',e=>e.textContent)).includes('O15'));
ok('同批播报合并而非丢弃（新局+落子都保留）',await page.evaluate(async()=>{
  setMode('pvp');newGame();placeAt(7,7,1);
  await new Promise(r=>setTimeout(r,150));
  const t=document.getElementById('a11yStatus').textContent;
  return t.includes('新的一局开始')&&t.includes('H8');
}));
/* 恢复存档：回放不走 placeAt，必须单独播报真实局面 */
await page.evaluate(()=>{
  history.length=0;
  localStorage.setItem('yirenju.settings',JSON.stringify({side:'B',mode:'pvp'}));
  localStorage.setItem('yirenju.session',JSON.stringify({mode:'pvp',over:false,elapsed:7,
    moves:[{x:7,y:7},{x:8,y:8},{x:6,y:6}]}));
});
await page.reload({waitUntil:'load'});await page.waitForTimeout(250);
await waitAnn('已恢复对局');
ok('恢复存档播报真实局面',(await page.$eval('#a11yStatus',e=>e.textContent)).includes('已恢复对局，共 3 手'));
/* 2. PvP：三三禁手拒绝落子 + ×标记；光标停在禁手点的提示也在这一局面上验 */
await page.evaluate(()=>{setMode('pvp');newGame();});
for(const [x,y] of [[6,7],[13,13],[8,7],[13,12],[7,6],[13,11],[7,8],[12,13]])await clickCell(x,y);
const fs=await page.evaluate(()=>({size:foulSet.size,has119:foulSet.has(7*16+7)}));
ok('foulSet 非空且含 (7,7)',fs.size>0&&fs.has119,JSON.stringify(fs));
await page.screenshot({path:'/tmp/renju-foul.png'});
await clickCell(7,7); /* 禁手点：应被拒绝 */
const toast=(await page.textContent('#toast'))||'';
ok('toast 提示禁手',toast.includes('禁手'),toast);
ok('禁手也通过 aria-live 播报',((await page.$eval('#a11yStatus',e=>e.textContent))||'').includes('禁手'));
await page.evaluate(()=>{cursor={x:7,y:7};kbdCursor=true;announceCursor();});
await waitAnn('光标');
const cursorAnn=await page.$eval('#a11yStatus',e=>e.textContent);
ok('光标停在禁手点会提示禁手',cursorAnn.includes('光标 H8')&&cursorAnn.includes('三三禁手'),cursorAnn);
ok('禁手后未落子（仍 8 手）',(await histLen())===8,'len='+(await histLen()));
ok('禁手点有 × 且 ghost 抑制：foulSet 仍含 119',await page.evaluate(()=>foulSet.has(119)));
await clickCell(7,5); /* 合法点 */
ok('合法点可落子（9 手）',(await histLen())===9,'len='+(await histLen()));

/* 3. PvP：黑方恰好五连胜 */
await page.evaluate(()=>newGame());
for(const [x,y] of [[4,4],[13,13],[5,4],[13,12],[6,4],[13,11],[7,4],[12,13]])await clickCell(x,y);
await clickCell(8,4);
await page.waitForTimeout(1000);
ok('黑棋五连胜对话框',(await dlgText()).includes('黑棋获胜'),(await dlgText()).slice(0,40));

/* 4. PvP：白棋一手六连（overline）胜 */
await page.evaluate(()=>{closeDialog();newGame();});
for(const [x,y] of [[0,0],[4,4],[0,1],[5,4],[0,2],[6,4],[0,3],[7,4],[1,1],[9,4],[2,2]])await clickCell(x,y);
await clickCell(8,4);
await page.waitForTimeout(1000);
const dt=await dlgText();
ok('白棋六连胜对话框',dt.includes('白棋获胜'),dt.slice(0,40));
ok('长连胜播报含「长连」',((await page.$eval('#a11yStatus',e=>e.textContent))||'').includes('连成五子或长连'));
ok('winCells=6',await page.evaluate(()=>winCells&&winCells.length===6));

/* 5. 人机：简单 AI 应手正常 */
await page.evaluate(()=>{closeDialog();setMode('ai-easy');newGame();});
await clickCell(7,7);
await page.waitForTimeout(1500);
ok('AI 应手后共 2 手',(await histLen())===2,'len='+(await histLen()));
ok('AI 落子也有播报',await page.evaluate(async()=>{
  await new Promise(r=>setTimeout(r,150));
  const t=document.getElementById('a11yStatus').textContent;
  return t.includes('第 2 手')&&t.includes('轮到黑棋');
}));
ok('AI Worker 已挂载自举',await page.evaluate(()=>typeof aiWorker==='object'&&aiWorker!==null));

/* 6. 帮助弹窗（规则说明） */
await page.evaluate(()=>showHelp());
ok('规则弹窗标题=规则说明',(await page.$eval('.dlg-title',el=>el.textContent).catch(()=>'')).trim()==='规则说明');
ok('帮助含三三禁手',(await dlgText()).includes('三三禁手'));
ok('帮助含长连禁手',(await dlgText()).includes('长连禁手'));
await page.evaluate(()=>closeDialog());

/* 7. 什么是连珠弹窗 */
await page.evaluate(()=>showWhatIsRenju());
ok('连珠弹窗标题=什么是连珠？',(await page.$eval('.dlg-title',el=>el.textContent).catch(()=>'')).includes('什么是连珠'));
ok('连珠弹窗含 RIF',(await dlgText()).includes('RIF'));
await page.evaluate(()=>closeDialog());

/* 8. AI 执黑：切换后 AI 自动开出第一手（天元） */
await page.evaluate(()=>{closeDialog();setMode('ai-easy');applySide('W');newGame();});
await page.waitForFunction(()=>history.length===1,{timeout:6000});
const first=await page.evaluate(()=>({x:history[0].x,y:history[0].y,p:history[0].p}));
ok('我执白：AI 执黑自动先手天元',first.p===1&&first.x===7&&first.y===7,JSON.stringify(first));
ok('执子行显示（人机）',(await page.$eval('#sides',el=>getComputedStyle(el).display))==='flex');

/* 9. 执子行在双人模式隐藏 */
await page.evaluate(()=>setMode('pvp'));
ok('执子行隐藏（双人）',(await page.$eval('#sides',el=>getComputedStyle(el).display))==='none');
await page.evaluate(()=>setMode('ai-easy'));

/* 10. 我执白时真实点击：白棋无禁手（PvP 中白双三点可落） */
await page.evaluate(()=>{setMode('pvp');newGame();});
/* 黑子隔一格散落在左边线（互不成形），白子围出 (7,7) 的双三形。共 9 手，第 10 手才轮到白棋；
   旧序列只有 8 手，(7,7) 实际由黑棋落下（四周全是白子，本就不是禁手），用例形同虚设 */
for(const [x,y] of [[0,0],[6,7],[0,2],[8,7],[0,4],[7,6],[0,6],[7,8],[0,8]])await clickCell(x,y);
await clickCell(7,7); /* 白棋在“三三形位”落子——白无禁手 */
ok('白棋无禁手（双三位可落）',await page.evaluate(()=>{const m=history[history.length-1];
  return history.length===10&&m.p===WHITE&&m.x===7&&m.y===7;}),'len='+(await histLen()));

/* 11. 执白且盘上只有 AI 首手：没有玩家的棋可悔，悔棋按钮禁用，悔棋不让 AI 原样重算 */
await page.evaluate(()=>{setMode('ai-easy');applySide('W');newGame();});
await page.waitForFunction(()=>history.length===1&&!aiThinking,{timeout:6000});
ok('执白仅有 AI 首手时悔棋按钮禁用',await page.$eval('#btnUndo',el=>el.disabled));
ok('执白仅有 AI 首手时悔棋为空操作',await page.evaluate(()=>{undo();return history.length===1&&!aiThinking;}));
await clickCell(8,8);
await page.waitForFunction(()=>history.length===3&&!aiThinking,{timeout:6000});
ok('执白落子后悔棋撤回一个回合并保留 AI 首手',await page.evaluate(()=>{undo();
  return history.length===1&&history[0].p===BLACK&&turn===WHITE&&!aiThinking;}));

/* 12. 执白胜局计入 w 桶且文案含“执白” */
await page.evaluate(()=>{newGame();
  for(let i=0;i<5;i++)placeAt(4+i,4,2); /* 直连五白（harness 直调） */
});
await page.waitForTimeout(1000);
ok('执白胜计入 records.w 桶',await page.evaluate(()=>records.w.easy.w===1),await page.evaluate(()=>JSON.stringify(records.w.easy)));
ok('执白胜文案含“执白”',(await dlgText()).includes('执白'));
ok('执黑桶不受影响',await page.evaluate(()=>records.b.easy.w===0&&records.b.easy.l===0));
await page.evaluate(()=>{closeDialog();applySide('B');newGame();});
/* 13. 平局不计入负场、Ctrl+R 不误触重开、750ms 内重开不弹旧终局窗、配色弹窗聚焦与归还焦点 */
ok('平局不计入战绩负场',await page.evaluate(()=>{
  setMode('ai-easy');applySide('B');newGame();
  const l0=records.b.easy.l;
  over=true;winner=0;onGameEnd(0);
  const okDraw=records.b.easy.l===l0;
  newGame();
  return okDraw;
}));
await page.evaluate(()=>{setMode('pvp');newGame();placeAt(7,7,turn);});
await page.keyboard.press('Control+r');
ok('Ctrl+R 不误触重开清空棋局',(await histLen())===1);
ok('终局后 750ms 内重开不会弹出过期结算窗',await page.evaluate(async()=>{
  setMode('pvp');newGame();
  for(let i=0;i<5;i++)placeAt(3+i,3,1);
  newGame();
  await new Promise(r=>setTimeout(r,820));
  return !dialogOpenFlag&&scrim.hidden===true;
}));
ok('配色弹窗自动聚焦当前色块且关闭后归还焦点至棋盘',await page.evaluate(async()=>{
  applyAccent('green');showPalette();   /* 选非首个色块：焦点若落到第一个按钮（紫色）即为回归 */
  await new Promise(r=>setTimeout(r,60));
  const focusedInDlg=document.activeElement&&document.activeElement.dataset.accent==='green';
  closeDialog();applyAccent('purple');
  return focusedInDlg&&document.activeElement===document.getElementById('board');
}));
ok('配色色块的提示与读屏名称为中文色名',await page.evaluate(()=>{
  showPalette();
  const sw=[...dialog.querySelectorAll('.swatch')];
  const names=sw.map(b=>b.getAttribute('aria-label')).join(),titled=sw.every(b=>b.title===b.getAttribute('aria-label'));
  closeDialog();
  return titled&&names==='紫色,蓝色,青色,绿色,黄色,橙色,粉色,红色';
}));
ok('新弹窗从顶部开始，不沿用上一个弹窗的滚动位置',await page.evaluate(async()=>{
  dialog.style.maxHeight='160px';      /* 桌面视口下内容放得下，压低高度上限以制造滚动 */
  showHelp();dialog.scrollTop=9999;
  const scrolled=dialog.scrollTop>0;
  closeDialog();
  await new Promise(r=>setTimeout(r,50));
  showWhatIsRenju();
  const top=dialog.scrollTop;
  closeDialog();dialog.style.maxHeight='';
  return scrolled&&top===0;
}));
ok('theme-color 跟随手动切换的主题与配色，并与页面背景同色',await page.evaluate(()=>{
  const metas=[...document.querySelectorAll('meta[name="theme-color"]')];
  /* body 的背景带 .3s 过渡，另挂一个不带过渡的探针读 --bg 的最终值（计算值可能是 rgb() 或 color(srgb …)） */
  const probe=document.body.appendChild(document.createElement('i'));
  probe.style.cssText='background:var(--bg);transition:none';
  const synced=()=>{
    const s=getComputedStyle(probe).backgroundColor,v=s.match(/[\d.]+/g).slice(0,3).map(Number);
    const bg=s.startsWith('color(')?v.map(n=>n*255):v;
    return metas.length===2&&metas.every(m=>hex2rgb(m.content).every((c,i)=>Math.abs(c-bg[i])<=1));
  };
  applyTheme('light');applyAccent('green');
  const light=synced();
  applyTheme('dark');applyAccent('purple');
  const dark=synced();
  probe.remove();
  return light&&dark;
}));
ok('菜单按钮的 aria-expanded 随开合同步',await page.evaluate(()=>{
  const b=document.getElementById('btnMenu'),st=()=>b.getAttribute('aria-expanded')+'/'+menu.classList.contains('open');
  const seq=[st()];
  b.click();seq.push(st());                 /* 展开 */
  document.body.click();seq.push(st());     /* 点菜单外收起 */
  b.click();document.querySelector('.menu-item[data-act="help"]').click();seq.push(st());   /* 选中菜单项收起 */
  closeDialog();
  return seq.join(' ')==='false/false true/true false/false false/false';
}));
/* 菜单展开时点在棋盘上的那一下只负责收起菜单 */
await page.evaluate(()=>{closeDialog();setMode('pvp');newGame();});
await page.locator('#btnMenu').click();
await clickCell(3,12);
ok('菜单展开时点击棋盘只收起菜单、不落子',(await histLen())===0&&await page.evaluate(()=>!menu.classList.contains('open')),'len='+(await histLen()));
await clickCell(3,12);
ok('菜单收起后同一点可正常落子',(await histLen())===1,'len='+(await histLen()));
ok('战绩弹窗不渲染被改坏的存储条目',await page.evaluate(()=>{
  const keep=records.b.easy;
  records.b.easy={w:'<i id="recXss">9</i>',l:1};
  showRecords();
  const clean=!document.getElementById('recXss')&&!dialog.textContent.includes('NaN');
  closeDialog();records.b.easy=keep;
  return clean;
}));
ok('聚焦主按钮不会把超出一屏的弹窗滚到底部',await page.evaluate(async()=>{
  dialog.style.maxHeight='160px';
  showHelp();
  await new Promise(r=>setTimeout(r,80));    /* 等 30ms 的延迟聚焦生效 */
  const top=dialog.scrollTop,focused=!!document.activeElement&&document.activeElement.dataset.cmd==='ok';
  closeDialog();dialog.style.maxHeight='';
  return focused&&top===0;
}));
/* 横屏手机（宽度不到两栏断点、高度很小）：棋盘必须能整盘放进一屏 */
await page.setViewportSize({width:740,height:360});
await page.waitForTimeout(250);
{
  const h=await page.evaluate(()=>document.getElementById('board').getBoundingClientRect().height);
  ok('横屏窄视口下棋盘不高于视口',h>=240&&h<=360,'h='+h);
}
await page.setViewportSize({width:1280,height:900});
await page.waitForTimeout(250);
/* 状态卡片不得截断回合文字：手机常见宽度与桌面两栏各验一次（最后停在本套件的标准视口） */
for(const [w,h] of [[360,740],[1280,900]]){
  await page.setViewportSize({width:w,height:h});
  await page.waitForTimeout(250);
  const clip=await page.evaluate(()=>{
    const tv=document.getElementById('turnValue'),keep=tv.innerHTML;let worst=0;
    for(const t of ['你的回合','AI 思考中…','黑棋回合','白棋获胜']){
      tv.innerHTML=dotHTML(1)+'<span>'+t+'</span>';
      worst=Math.max(worst,tv.scrollWidth-tv.clientWidth);
    }
    tv.innerHTML=keep;
    return worst;
  });
  ok('回合状态文字不被卡片截断（视口宽 '+w+'）',clip<=0,'clip='+clip+'px');
  if(w===360){
    ok('窄屏下 toast 不被挤成半屏宽而折行',await page.evaluate(()=>{
      const t=document.getElementById('toast');
      toast('记录已清除');const oneLine=t.offsetHeight;
      toast('禁手：三三禁手，此处不可落子');
      const r=t.getBoundingClientRect();
      return t.offsetHeight===oneLine&&r.left>=0&&r.right<=360;
    }));
  }
}

/* 14. 仅主键落子；长按 Z / R 不连发 */
await page.evaluate(()=>{closeDialog();setMode('pvp');newGame();});
{
  const pt=await page.evaluate(()=>{const G=geom(),r=document.getElementById('board').getBoundingClientRect();
    return {px:r.left+G.m+7*G.g,py:r.top+G.m+7*G.g};});
  await page.mouse.click(pt.px,pt.py,{button:'right'});
  await page.mouse.click(pt.px,pt.py,{button:'middle'});
  await page.waitForTimeout(80);
  ok('右键/中键不落子',(await histLen())===0,'len='+(await histLen()));
  await page.mouse.click(pt.px,pt.py);
  ok('左键仍可落子',(await histLen())===1);
}
await page.evaluate(()=>{newGame();placeAt(7,7,turn);placeAt(8,8,turn);placeAt(9,9,turn);});
await page.locator('#board').focus();
await page.keyboard.down('z');await page.keyboard.down('z');await page.keyboard.down('z');await page.keyboard.up('z');
ok('长按 Z 只悔一手',(await histLen())===2,'len='+(await histLen()));
await page.keyboard.down('r');await page.keyboard.down('r');await page.keyboard.up('r');
ok('长按 R 只重开一次',(await histLen())===0&&await page.evaluate(()=>!over));

/* 15. 悔棋后必须轮到玩家 */
ok('人机：玩家制胜后悔棋只撤自己那手并回到玩家回合',await page.evaluate(()=>{
  setMode('ai-easy');applySide('B');newGame(true);
  const seq=[[3,3],[3,10],[4,3],[4,10],[5,3],[5,10],[6,3],[6,10],[7,3]];
  seq.forEach((m,i)=>placeAt(m[0],m[1],i%2?WHITE:BLACK));
  const wasOver=over&&winner===BLACK;
  undo();
  return wasOver&&!over&&history.length===8&&turn===BLACK&&!aiThinking;
}));
ok('人机：AI 获胜后悔棋撤两手并回到玩家回合',await page.evaluate(()=>{
  newGame(true);
  const seq=[[0,0],[3,10],[0,2],[4,10],[0,4],[5,10],[0,6],[6,10],[0,8],[7,10]];
  seq.forEach((m,i)=>placeAt(m[0],m[1],i%2?WHITE:BLACK));
  const wasOver=over&&winner===WHITE;
  undo();
  return wasOver&&!over&&history.length===8&&turn===BLACK&&!aiThinking;
}));
await page.evaluate(()=>{newGame(true);});

/* 16. AI 线程健壮性：过期回调不覆盖新思考态、重开换新 Worker、Worker 报错回退主线程 */
await page.evaluate(()=>{closeDialog();setMode('ai-easy');applySide('W');});
ok('主线程回退：重开后旧回调到点不清掉新一局的思考态',await page.evaluate(async()=>{
  dropWorker();
  const rnd=Math.random;
  Math.random=()=>0;newGame();          /* 旧回调约 420ms 触发 */
  Math.random=()=>0.99;newGame();       /* 新回调约 720ms 触发 */
  Math.random=rnd;
  await new Promise(r=>setTimeout(r,550));
  const still=aiThinking===true&&history.length===0;
  await new Promise(r=>setTimeout(r,500));
  initAiWorker();
  return still&&history.length===1&&!aiThinking;
}));
ok('思考中重开会换新的 Worker',await page.evaluate(()=>{
  newGame(true);
  const w0=aiWorker;newGame();           /* AI 先手：进入思考 */
  const thinking=aiThinking;newGame();   /* 思考中再次重开 */
  return !!w0&&thinking&&aiWorker!==null&&aiWorker!==w0;
}));
/* 超时记一条 FAIL 并继续跑后续用例；旧写法 ok(...,true) 恒真，超时则直接抛错中断整个套件 */
ok('换 Worker 后 AI 仍能正常开局',await page.waitForFunction(()=>history.length===1&&!aiThinking,{timeout:6000})
  .then(()=>true,()=>false),'len='+(await histLen()));
await page.evaluate(()=>{newGame();});
ok('Worker 报错：思考态不卡死，改由主线程落子',await page.evaluate(async()=>{
  const thinking=aiThinking,w=aiWorker;
  w.onerror({preventDefault(){}});
  const dropped=aiWorker===null;
  await new Promise(r=>setTimeout(r,1200));
  const done=history.length===1&&!aiThinking;
  initAiWorker();
  return thinking&&dropped&&done;
}));
await page.evaluate(()=>{applySide('B');newGame(true);});
ok('Worker 构造失败会撤销 Blob URL',await page.evaluate(()=>{
  dropWorker();
  const NativeWorker=window.Worker,create=URL.createObjectURL,revoke=URL.revokeObjectURL;
  let url='',revoked='';
  URL.createObjectURL=b=>{url=create.call(URL,b);return url;};
  URL.revokeObjectURL=u=>{revoked=u;revoke.call(URL,u);};
  window.Worker=function(){throw new Error('blocked');};
  try{initAiWorker();}finally{
    window.Worker=NativeWorker;URL.createObjectURL=create;URL.revokeObjectURL=revoke;
  }
  const cleaned=!!url&&revoked===url&&aiWorker===null&&aiWorkerUrl===null;
  if(url&&revoked!==url)revoke.call(URL,url); /* 旧实现也让测试自身不留泄漏 */
  initAiWorker();
  return cleaned;
}));
ok('主线程搜索中途抛错后按棋谱复原盘面，不残留试落的棋子',await page.evaluate(async()=>{
  setMode('ai-easy');applySide('B');newGame(true);
  dropWorker();workerRebuild=false;   /* 前面的用例可能留下“下一手重建 Worker”的标记：这里必须走主线程回退 */
  const real=aiChoose;
  aiChoose=p=>{pushStone(0,0,p);throw new Error('boom');};   /* 模拟搜索途中（已试落一子）抛错 */
  placeAt(7,7,BLACK);maybeAI();
  await new Promise(r=>setTimeout(r,900));
  aiChoose=real;
  const clean=board[0][0]===EMPTY&&boardStones===1&&history.length===1&&!aiThinking;
  initAiWorker();newGame(true);
  return clean;
}));

/* 17. 计时按墙钟推算：定时器被节流/暂停时不少算时间 */
ok('计时按墙钟推算且存档用时为真实值',await page.evaluate(async()=>{
  setMode('pvp');newGame(true);placeAt(7,7,turn);
  const real=Date.now;
  Date.now=()=>real()+90000;             /* 模拟 90 秒内没有任何 tick */
  await new Promise(r=>setTimeout(r,400));
  const shown=document.getElementById('timer').textContent;
  saveSession();
  const saved=JSON.parse(localStorage.getItem('yirenju.session')).elapsed;
  Date.now=real;
  return shown==='01:30'&&saved>=90&&saved<93;
}));
/* 固定墙钟，刷新前后的两段时间应能凑满一秒。 */
{
  const tab=await browser.newPage();
  await tab.addInitScript(()=>{Date.now=()=>10000;});
  await tab.goto('http://localhost:8600/'+pageName);
  await tab.evaluate(()=>{
    setMode('pvp');newGame(true);placeAt(7,7,turn);
    Date.now=()=>10600;saveSession();
  });
  await tab.reload();
  ok('刷新续局保留不足一秒的用时',await tab.evaluate(()=>{
    Date.now=()=>10400;saveSession();
    return history.length===1&&elapsed===1&&timerFrac===0;
  }));
  await tab.close();
}
ok('悔至空盘后用时归零，新落子不继承旧计时',await page.evaluate(()=>{
  setMode('pvp');newGame(true);placeAt(7,7,turn);
  timerLast-=91000;           /* 模拟停在第一手 91 秒后悔棋，无需真的等待 */
  undo();
  const reset=history.length===0&&!timerRunning&&elapsed===0&&timerFrac===0
    &&document.getElementById('timer').textContent==='00:00';
  placeAt(7,7,turn);
  const saved=JSON.parse(localStorage.getItem('yirenju.session'));
  return reset&&elapsed===0&&document.getElementById('timer').textContent==='00:00'
    &&saved.elapsed===0;
}));
ok('终局停表后用时不再增长',await page.evaluate(async()=>{
  newGame(true);placeAt(7,7,1);placeAt(0,0,2);placeAt(8,7,1);placeAt(0,2,2);placeAt(9,7,1);placeAt(0,4,2);placeAt(10,7,1);placeAt(0,6,2);placeAt(11,7,1);
  const t=elapsed;
  await new Promise(r=>setTimeout(r,1300));
  return over&&elapsed===t&&!timerRunning;
}));
await page.evaluate(()=>{closeDialog();newGame(true);});

ok('同一次后台停留多次补存合计最多计五分钟，回到前台正常计时',await page.evaluate(()=>{
  const real=Date.now;
  let now=10000,hidden=false;
  Date.now=()=>now;
  Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden});
  const change=v=>{hidden=v;document.dispatchEvent(new Event('visibilitychange'));};
  try{
    setMode('pvp');newGame(true);placeAt(7,7,turn);
    now+=1500;change(true);
    now+=240000;saveSession(true);
    now+=240000;window.dispatchEvent(new Event('pagehide'));
    const saved=LS.get('session');
    now+=240000;change(false);
    now+=1200;syncElapsed();
    return saved.elapsed===301&&saved.timerFrac===500&&elapsed===302&&timerFrac===700;
  }finally{delete document.hidden;Date.now=real;newGame(true);}
}));

/* 18. 存储中的主题/配色无效时回落到合法值 */
await page.evaluate(()=>{history.length=0;localStorage.setItem('yirenju.settings',JSON.stringify({theme:'foo',accent:'bar'}));});
await page.reload();await page.waitForTimeout(250);
ok('无效主题/配色回落到合法值',await page.evaluate(()=>{
  const d=document.documentElement.dataset;
  return (d.theme==='dark'||d.theme==='light')&&d.accent==='purple'
    &&['dark','light'].includes(JSON.parse(localStorage.getItem('yirenju.settings')).theme);
}));
await page.evaluate(()=>{history.length=0;localStorage.setItem('yirenju.settings',JSON.stringify({sound:'false'}));});
await page.reload();await page.waitForTimeout(250);
ok('非布尔 sound 归一化为开启',await page.evaluate(()=>settings.sound===true&&document.getElementById('soundText').textContent.includes('开')));
await page.evaluate(()=>{history.length=0;localStorage.setItem('yirenju.settings',JSON.stringify({mode:'constructor'}));});
await page.reload();await page.waitForTimeout(250);
ok('原型继承键不能作为对局模式',await page.evaluate(()=>mode==='ai-easy'&&settings.mode==='ai-easy'
  &&['constructor','toString','__proto__'].every(m=>!MODES_OK(m))
  &&['ai-easy','ai-medium','ai-hard','ai-expert','pvp'].every(m=>MODES_OK(m))));
await page.evaluate(()=>{history.length=0;localStorage.clear();});

/* 19. 多标签页：记战绩前先与存储对齐，内存里的旧副本不得覆盖别页刚记下的胜负 */
ok('记战绩前与存储对齐，不覆盖别的标签页刚记下的胜负',await page.evaluate(()=>{
  setMode('ai-easy');applySide('B');newGame(true);
  records={b:DEFREC(),w:DEFREC()};LS.set('records',records);
  const other=JSON.parse(localStorage.getItem('yirenju.records'));
  other.b.easy.w=1;localStorage.setItem('yirenju.records',JSON.stringify(other));  /* 另一页刚赢了一局 */
  over=true;winner=WHITE;onGameEnd(WHITE);                                         /* 本页输了一局 */
  const s=JSON.parse(localStorage.getItem('yirenju.records')).b.easy;
  showRecords();
  const shown=document.getElementById('dialog').textContent.includes('1 胜 / 1 负');
  closeDialog();newGame(true);
  records={b:DEFREC(),w:DEFREC()};LS.set('records',records);
  return s.w===1&&s.l===1&&shown;
}));
await page.evaluate(()=>{history.length=0;localStorage.clear();});

/* 20. 黑方全盘只剩禁手点：按与 AI 相同的规则判负终局（旧版人执黑/双人对局在此卡死） */
ok('黑方无合法落点时判负终局，弹窗与播报说明原因',await page.evaluate(async()=>{
  setMode('pvp');newGame(true);
  const real=blackLegality,save=LS.set;
  let lastSaved=0;
  LS.set=(k,v)=>{
    if(k==='session'&&v)lastSaved=v.moves.length;
    return save(k,v);
  };
  blackLegality=()=>'33';                  /* 模拟每个空点都是禁手 */
  /* 无五连铺盘：按 (x+2y)%4 分两色，横竖斜任何方向的连子都不超过两颗 */
  const B=[],W=[];
  for(let y=0;y<N;y++)for(let x=0;x<N;x++)(((x+2*y)%4)<2?B:W).push([x,y]);
  try{
    for(let i=0;!over&&i<Math.min(B.length,W.length);i++){
      placeAt(B[i][0],B[i][1],BLACK);
      if(!over)placeAt(W[i][0],W[i][1],WHITE);
    }
  }finally{blackLegality=real;LS.set=save;}
  await new Promise(r=>setTimeout(r,900));
  const ended=over&&winner===WHITE&&!winCells&&turn===BLACK&&history.length<N*N&&!timerRunning;
  const last=history[history.length-1],status=document.getElementById('a11yStatus').textContent;
  const told=document.getElementById('dialog').textContent.includes('黑棋已无可落子之处')
    &&status.includes(`白棋 ${coordLabel(last.x,last.y)}，黑棋已无可落子之处，白棋获胜`)
    &&!status.includes(`第 ${history.length} 手，轮到黑棋`);
  const cleared=lastSaved===history.length-1&&LS.get('session')===null;
  closeDialog();newGame(true);
  return ended&&told&&cleared;
}));
await page.evaluate(()=>{history.length=0;localStorage.clear();});

/* 21. 离开页面时（关闭、刷新、跳转、进入 bfcache）由 pagehide 存档进行中的对局 */
ok('pagehide 补存本页未被替换的棋局用时',await page.evaluate(()=>{
  setMode('pvp');newGame(true);placeAt(7,7,turn);
  timerLast-=60000;
  window.dispatchEvent(new Event('pagehide'));
  return LS.get('session').elapsed>=60;
}));
ok('pagehide 时存档进行中的对局',await page.evaluate(()=>{
  setMode('pvp');newGame(true);placeAt(7,7,turn);placeAt(8,8,turn);
  localStorage.removeItem('yirenju.session');
  window.dispatchEvent(new Event('pagehide'));
  const s=JSON.parse(localStorage.getItem('yirenju.session')||'null');
  newGame(true);
  return !!s&&s.mode==='pvp'&&s.moves.length===2;
}));
await page.evaluate(()=>{history.length=0;localStorage.clear();});

/* 旧存档能读，空间不足以写回更大的新格式；缩短为 null 仍会成功。 */
{
  const tab=await browser.newPage();
  await tab.addInitScript(()=>{
    const key='yirenju.session';
    const raw=JSON.stringify({mode:'pvp',moves:[{x:7,y:7}],elapsed:42});
    localStorage.setItem(key,raw);
    const write=Storage.prototype.setItem;
    window.restoreWrites=()=>{Storage.prototype.setItem=write;};
    Storage.prototype.setItem=function(k,v){
      if(k===key&&v.length>raw.length)throw new DOMException('full','QuotaExceededError');
      return write.call(this,k,v);
    };
  });
  await tab.goto('http://localhost:8600/'+pageName);
  ok('续局写回空间不足时仍保留原棋谱',await tab.evaluate(()=>
    history.length===1&&board[7][7]===BLACK&&LS.get('session')?.elapsed===42
  ));
  ok('释放空间后隐藏页面可补存续下的棋局',await tab.evaluate(()=>{
    placeAt(8,8,turn);
    restoreWrites();
    window.dispatchEvent(new Event('pagehide'));
    return LS.get('session')?.moves.length===2;
  }));
  await tab.close();
}

/* 22. 系统开启「减少动态效果」时 canvas 不播落子缩放（CSS 动画早已按此关闭） */
const animQueued=()=>page.evaluate(()=>{
  setMode('pvp');newGame(true);placeAt(7,7,turn);
  drawQueued=false;drawBoard();        /* 刚落子的 150ms 内：有动画时 drawBoard 会接着排下一帧 */
  const q=drawQueued;newGame(true);return q;
});
const animDefault=await animQueued();
/* Firefox / WebKit 里已创建的 MediaQueryList 要到下一次渲染更新才刷新 matches：等页面看到新取值再断言 */
await page.emulateMedia({reducedMotion:'reduce'});
await page.waitForFunction(()=>reducedMotionMQ.matches);
const animReduced=await animQueued();
await page.emulateMedia({reducedMotion:null});
await page.waitForFunction(()=>!reducedMotionMQ.matches);
ok('减少动态效果时 canvas 不播落子缩放',animDefault===true&&animReduced===false,`default=${animDefault} reduced=${animReduced}`);
await page.evaluate(()=>{history.length=0;localStorage.clear();});

/* 23. 多标签页：别页改了主题/配色/音效，本页同步套用，之后的回写不再把它改回去。
   两个标签页须在同一上下文里才共用 localStorage、真实收到 storage 事件，故单开一个上下文。 */
{
  const ctx=await browser.newContext();
  const tabA=await ctx.newPage(),tabB=await ctx.newPage();
  for(const t of [tabA,tabB])await t.goto('http://localhost:8600/'+pageName,{waitUntil:'load'});
  await tabA.evaluate(()=>{applyTheme('light');applyAccent('purple');});
  await tabB.waitForTimeout(150);
  await tabB.evaluate(()=>{applyTheme('dark');applyAccent('teal');settings.sound=false;LS.set('settings',settings);});
  await tabA.waitForTimeout(200);
  const r=await tabA.evaluate(()=>{
    const d=document.documentElement.dataset;
    const live=d.theme==='dark'&&d.accent==='teal'&&settings.sound===false
      &&document.getElementById('soundText').textContent.includes('关');
    setMode(mode);                                   /* 本页任意一次整体回写 settings */
    const s=JSON.parse(localStorage.getItem('yirenju.settings'));
    return {live,kept:s.theme==='dark'&&s.accent==='teal'&&s.sound===false};
  });
  await tabA.evaluate(()=>{setMode('pvp');newGame(true);placeAt(7,7,turn);});
  await tabB.reload();
  await tabB.evaluate(()=>placeAt(8,8,turn));
  ok('旧页隐藏不回滚别页续下的棋局',await tabA.evaluate(()=>{
    window.dispatchEvent(new Event('pagehide'));
    return LS.get('session').moves.length===2;
  }));
  await tabB.evaluate(()=>newGame(true));
  ok('旧页隐藏不复活别页清除的棋局',await tabA.evaluate(()=>{
    window.dispatchEvent(new Event('pagehide'));
    return LS.get('session')===null;
  }));
  /* A 等待 AI 回应时，B 已重开或另下一局。A 的自动回手只应更新本页。 */
  for(const replace of [false,true]){
    await tabA.evaluate(()=>{
      setMode('ai-easy');applySide('B');newGame(true);
      placeAt(7,7,BLACK);
    });
    const saved=await tabB.evaluate(replace=>{
      newGame(true);
      if(replace)placeAt(2,3,BLACK);
      return localStorage.getItem('yirenju.session');
    },replace);
    await tabA.evaluate(()=>maybeAI()); /* 固定顺序，不依赖 AI 思考用时 */
    await tabA.waitForFunction(()=>history.length===2&&!aiThinking);
    ok(replace?'AI 回手不覆盖别页新局':'AI 回手不复活别页清除的棋局',await tabA.evaluate(saved=>{
      window.dispatchEvent(new Event('pagehide'));
      return localStorage.getItem('yirenju.session')===saved;
    },saved));
  }
  await ctx.close();
  ok('别的标签页改了主题/配色/音效：本页同步套用，回写不覆盖',r.live&&r.kept,JSON.stringify(r));
}

/* 别页写入的通知还在排队时，本页已经选了新配色。 */
ok('晚到的设置事件不会撤销新配色或让下次写入回滚',await page.evaluate(()=>{
  applyAccent('blue');
  const stale=localStorage.getItem('yirenju.settings');
  applyAccent('teal');
  window.dispatchEvent(new StorageEvent('storage',{key:'yirenju.settings',newValue:stale}));
  setMode(mode);
  return document.documentElement.dataset.accent==='teal'&&LS.get('settings').accent==='teal';
}));

/* 24. 已终局对局在 pagehide 时不得清空另一标签页保存的进行中存档 */
ok('已终局对局在 pagehide 时不覆盖别页进行中的存档',await page.evaluate(()=>{
  setMode('pvp');newGame(true);
  for(let i=0;i<5;i++){placeAt(3+i,3,1);if(!over)placeAt(3+i,10,2);}
  const other={mode:'pvp',moves:[{x:7,y:7}],elapsed:5,over:false,side:'B'};
  localStorage.setItem('yirenju.session',JSON.stringify(other));
  window.dispatchEvent(new Event('pagehide'));
  const s=JSON.parse(localStorage.getItem('yirenju.session')||'null');
  closeDialog();newGame(true);
  return !!s&&s.moves.length===1&&s.elapsed===5;
}));

/* 25. bfcache 恢复（pageshow persisted）重置计时基准并同步外部设置 */
ok('bfcache 恢复时重置计时基准并同步外部设置',await page.evaluate(()=>{
  setMode('pvp');newGame(true);placeAt(7,7,turn);
  applyTheme('dark');applyAccent('purple');
  timerLast-=60000;
  localStorage.setItem('yirenju.settings',JSON.stringify({theme:'light',accent:'teal',mode:'pvp',side:'B',sound:false}));
  const ev=new Event('pageshow');Object.defineProperty(ev,'persisted',{value:true});
  window.dispatchEvent(ev);
  syncElapsed();
  const d=document.documentElement.dataset;
  const res=elapsed<5&&d.theme==='light'&&d.accent==='teal'&&settings.sound===false;
  applyTheme('dark');applyAccent('purple');settings.sound=true;LS.set('settings',settings);updateSoundUI();
  newGame(true);
  return res;
}));

/* 26. 打开对话框自动收起菜单；菜单展开且焦点在 body 时屏蔽棋盘快捷键 */
ok('打开对话框自动收起已展开的菜单',await page.evaluate(()=>{
  setMenuOpen(true);
  showHelp();
  const closed=!menu.classList.contains('open')&&document.getElementById('btnMenu').getAttribute('aria-expanded')==='false';
  closeDialog();
  return closed;
}));
ok('菜单展开且焦点在 body 时屏蔽棋盘快捷键',await page.evaluate(()=>{
  setMode('pvp');newGame(true);placeAt(7,7,turn);
  document.activeElement&&document.activeElement.blur&&document.activeElement.blur();
  setMenuOpen(true);
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'r',bubbles:true}));
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'z',bubbles:true}));
  const kept=history.length===1&&menu.classList.contains('open');
  setMenuOpen(false);newGame(true);
  return kept;
}));

/* 27. 数组形态战绩桶与负数/小数计数被拒绝 */
ok('数组战绩桶与负数小数计数被归一化',await page.evaluate(()=>{
  const p=parseRecords({b:[],w:[]});
  const notArr=!Array.isArray(p.b)&&!Array.isArray(p.w);
  const bkt={easy:{w:-2,l:1},medium:{w:1.5,l:0}};
  const r1=recIn(bkt,'easy'),r2=recIn(bkt,'medium');
  return notArr&&r1.w===0&&r1.l===0&&r2.w===0&&r2.l===0;
}));
ok('单桶损坏的战绩保留完好桶且不嵌套 b/w 键',await page.evaluate(()=>{
  const p=parseRecords({b:{easy:{w:3,l:1}},w:[]});
  return p.b.easy.w===3&&p.b.easy.l===1&&!('b' in p.b)&&!('w' in p.b)&&!Array.isArray(p.w);
}));

/* 28. 恢复棋子无缩放动画、AI 回合光标报子、长按空格/回车防连发 */
ok('恢复的棋子不触发落子缩放动画',await page.evaluate(()=>{
  setMode('pvp');newGame(true);
  setCell(7,7,BLACK);history.push({x:7,y:7,p:BLACK,at:null});
  drawQueued=false;drawBoard();
  const q=drawQueued;newGame(true);return q===false;
}));
ok('AI 回合光标移到已有棋子时仍播报棋子',await page.evaluate(async()=>{
  setMode('ai-easy');applySide('B');newGame(true);
  setCell(7,7,BLACK);turn=WHITE;cursor={x:7,y:7};kbdCursor=true;
  announceCursor();
  await new Promise(r=>setTimeout(r,150));
  const t=document.getElementById('a11yStatus').textContent;
  newGame(true);
  return t.includes('光标 H8，已有黑棋');
}));
ok('长按空格或回车触发的重复按键不会落子',await page.evaluate(()=>{
  setMode('pvp');newGame(true);
  cursor={x:7,y:7};kbdCursor=true;
  document.getElementById('board').focus();
  document.dispatchEvent(new KeyboardEvent('keydown',{key:' ',repeat:true,bubbles:true}));
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',repeat:true,bubbles:true}));
  const empty=history.length===0;
  newGame(true);
  return empty;
}));

/* 29. 触摸抬起时再次确认位移与局面 */
ok('滑动、跨局面和跨棋盘边界的多指触摸不落子，轻点仍落子',await page.evaluate(()=>{
  setMode('pvp');newGame(true);
  const rect=canvas.getBoundingClientRect(),g=geom();
  const touch=(type,x)=>canvas.dispatchEvent(new PointerEvent('pointer'+type,{
    pointerType:'touch',pointerId:2,isPrimary:true,
    clientX:rect.left+g.m+x*g.g,clientY:rect.top+g.m+7*g.g
  }));
  touch('down',5);touch('up',7); /* 无中间 move 事件 */
  if(history.length)return false;
  touch('down',6);newGame(true);touch('up',6);
  if(history.length)return false;
  touch('down',6);placeAt(7,7,turn);touch('up',6);
  if(history.length!==1)return false;
  touch('down',6);undo();touch('up',6);
  if(history.length)return false;
  touch('down',7);
  document.body.dispatchEvent(new PointerEvent('pointerdown',{
    pointerType:'touch',pointerId:3,isPrimary:false,bubbles:true
  }));
  touch('up',7); /* 第二指按在棋盘外，第一指仍在原位 */
  if(history.length)return false;
  touch('down',7);touch('up',7);
  return history.length===1&&board[7][7]===BLACK;
}));
await page.evaluate(()=>newGame(true));

/* 30. 存储里的数组不能靠隐式转字符串命中模式或配色键 */
await page.evaluate(()=>{
  LS.set('settings',{mode:['pvp'],accent:['blue'],side:'B'});
  LS.set('session',{mode:['ai-hard'],moves:[{x:7,y:7}],over:false});
});
await page.reload();
ok('模式与配色只接受字符串，异常存档不影响开局',await page.evaluate(()=>
  mode==='ai-easy'&&settings.accent==='purple'&&history.length===0
  &&!MODES_OK({toString:null})&&!isAccent({toString:null})
));

/* 31. 打开确认框的同一次长按不能顺带确认清除 */
await page.evaluate(()=>{setMode('pvp');newGame(true);placeAt(7,7,BLACK);});
await page.click('#btnMenu');
await page.focus('.menu-item[data-act="clear"]');
await page.keyboard.down('Enter');
await page.waitForFunction(()=>dialog.contains(document.activeElement));
await page.keyboard.down('Enter');
await page.keyboard.up('Enter');
ok('长按回车打开清除确认框不丢失棋局',await page.evaluate(()=>
  dialogOpenFlag&&history.length===1&&LS.get('session')?.moves.length===1
));
if(await page.isVisible('[data-cmd="clear"]')){
  await page.focus('[data-cmd="clear"]');
  await page.keyboard.press('Enter');
  ok('单独确认仍可清除棋局',await page.evaluate(()=>!dialogOpenFlag&&!history.length&&LS.get('session')===null));
}

/* 32. 按钮的原生回车激活也会连发，不能一次悔掉多手 */
await page.evaluate(()=>{
  setMode('pvp');newGame(true);
  for(let x=6;x<=8;x++)placeAt(x,7,turn);
});
await page.focus('#btnUndo');
await page.keyboard.down('Enter');
await page.keyboard.down('Enter');
await page.keyboard.up('Enter');
ok('长按悔棋按钮只撤一手',await page.evaluate(()=>history.length===2&&LS.get('session')?.moves.length===2));
await page.keyboard.press('Enter');
ok('松开回车后可再次悔棋',await page.evaluate(()=>history.length===1));

/* 33. 横屏高度上限使棋盘恰为 300px，与 canvas 默认宽度相同，但默认高度只有 150px。 */
await page.setViewportSize({width:700,height:324});
await page.reload();
await page.waitForFunction(()=>canvas.style.width==='300px');
await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
ok('首次绘制 300px 棋盘不会裁掉下半盘',await page.evaluate(()=>canvas.width===300&&canvas.height===300));

/* 34. 输入法选词时的按键不应操作对局，部分浏览器只给出 229。 */
ok('输入法组合键不悔棋、重开、移动光标或落子',await page.evaluate(()=>{
  setMode('pvp');newGame(true);placeAt(7,7,BLACK);canvas.focus();
  cursor={x:8,y:7};kbdCursor=true;
  for(const key of ['z','r','d','Enter',' ']){
    const e=new KeyboardEvent('keydown',{key,isComposing:true,bubbles:true,cancelable:true});
    if(!canvas.dispatchEvent(e)||history.length!==1||board[7][7]!==BLACK||cursor.x!==8)return false;
  }
  canvas.dispatchEvent(new KeyboardEvent('keydown',{key:'r',keyCode:229,bubbles:true}));
  return history.length===1;
}));
await page.keyboard.press('r');
ok('输入法组合结束后重开快捷键仍有效',(await histLen())===0);

/* 35. 弹窗打开后立即接管焦点，用户移到取消后不能跳回清除。 */
ok('确认框立即聚焦且不抢回用户已移动的焦点',await page.evaluate(async()=>{
  $('btnRestart').focus();
  showClearConfirm();
  const inside=dialog.contains(document.activeElement);
  const cancel=dialog.querySelector('[data-cmd="ok"]');
  cancel.focus();
  await new Promise(r=>setTimeout(r,60));
  const stayed=document.activeElement===cancel;
  closeDialog();
  return inside&&stayed&&document.activeElement===canvas;
}));

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail?1:0);
