// Заготовки ведущего для раздачи задач эпика 9u9 сторонним агентам и рецензентам.
// Загрузка в REPL Claude Code: eval там запрещён — прочитай этот файл и отправь его текст
// целиком кодом отдельного вызова REPL; после него задай globalThis.SP = '<scratchpad сессии>'.
// Порядок: statement → write st-<t>.md → submit (mk3 для Codex / mkGlm для GLM) → result → accept --push → rv → правки ТОМУ ЖЕ агенту (fix) → merge в saas → проверки корень+admin → push → bd close → удалить копию (сначала связки).

globalThis.R = 'M:/repos/Telegram-support-bot';
globalThis.P = 'Telegram-support-bot-9u9.';
globalThis.AT = 'C:/Users/Мшлштп01/.claude/plugins/cache/claude-external-agents/external-agents/0.3.0/runner/agent-task.mjs';
globalThis.WT = 'C:/Users/Мшлштп01/.agent-worktrees';
globalThis.cl = WT + '/Telegram-support-bot-clone'; // Codex пишет только сюда (на M: не может)
globalThis.verRoot = 'pnpm run lint && pnpm run typecheck && pnpm test';
globalThis.verAdmin = 'cd admin && pnpm run lint && pnpm run typecheck && pnpm test';
// SP задать в новой сессии: globalThis.SP = '<папка scratchpad сессии>'
globalThis.short = '\n## Отчёт\nreport.json: summary — не длиннее 5 строк.\n';
globalThis.chkRoot = '`pnpm run lint`, `pnpm run typecheck`, `pnpm test` в корне';
globalThis.integ = '\n7. Интеграционные тесты (нужен docker) писать можно, запускать не обязательно — укажи в отчёте.\n';

// Строки текста с номерами
globalThis.L = (t, a, b) => t.split('\n').slice(a - 1, b).map((l, i) => (a + i) + ': ' + l).join('\n');

// Постановка стороннему агенту: текст задачи beads + порядок работы
globalThis.statement = async function statement(id, extra) {
  const show = await $`bd show ${P+id}`.text();
  return `# ${P+id} — задача beads (текст и все комментарии ниже)

Ты исполнитель задачи в проекте Telegram-support-bot (TypeScript, Node 22, pnpm). Рабочая копия уже на твоей ветке, база — ветка saas. Коммит, push и PR не делай — это сделает ведущий.

## Сначала прочитай правила проекта (они к тебе сами не подгружаются)
- .claude/rules/project-conventions.md — стек, слои, имена, тесты (обязательно)
- .claude/rules/tdd-workflow.md, implementation-standard.md, logging-standard.md, resilience-standard.md
- .claude/rules/communication-style.md — тексты, комментарии и отчёт на простом русском

## Порядок работы
1. Работай по разбору INVESTIGATION и решениям «РЕШЕНО» в комментариях — они главнее догадок. Строки в разборе указаны на базе saas.
2. Файл не из списка «Правит» (комментарий ИСПОЛНИТЕЛЬ и разбор) понадобился — остановись и напиши об этом в open_questions отчёта, а не правь.
3. Найди всех, кто использует изменённое (функции, типы), и поправь их тесты.
4. Сначала тест, потом код. В отчёте покажи красный прогон новой проверки на старом коде (команда и строка падения).
5. Тексты интерфейса и сообщения — на русском. Без \`: any\`, без console.log, импорты бэкенда с расширением .js.
6. Перед сдачей прогони: ${extra.checks}. Все зелёные — иначе в отчёте честно, что красное и почему.
${extra.more ?? ''}
## Задача

\`\`\`
${show}
\`\`\`
`;
};

// Codex gpt-6.1-sol (6.2 Sol аккаунту недоступна): задание из ${SP}/st-<t>.md, ветка bd-<id> от origin/saas
globalThis.mk3 = (t, opts = []) => { const id = P + t, br = 'bd-' + id;
  const args = ['submit','--agent','codex','--model','gpt-6.1-sol','--base','origin/saas','--statement',`${SP}/st-${t}.md`,'--task-id',id+'-s61','--request-id',id+'-s61-submit','--branch',br,'--effort','high','--repo',cl,'--worktree',`${WT}/tsb-${t}`,'--setup','pnpm install --frozen-lockfile','--verify',verRoot,'--wait',...opts];
  return $`node ${AT} ${args}`.timeout(7200000).nothrow().then(r => { self.log(`[${t}] exit ${r.exitCode}: ` + r.stdout.slice(0, 600)); return r; }); };

// GLM-5.4: рабочая копия в M:/repos/.../.worktrees/bd-<id>
globalThis.mkGlm = (t, opts = []) => { const id = P + t, br = 'bd-' + id;
  const args = ['submit','--agent','glm','--model','glm-5.4','--base','origin/saas','--statement',`${SP}/st-${t}.md`,'--task-id',id,'--request-id',id+'-submit','--branch',br,'--worktree',`${R}/.worktrees/${br}`,'--effort','high','--repo',R,'--setup','pnpm install --frozen-lockfile && cd admin && pnpm install --frozen-lockfile','--verify',verRoot,'--verify',verAdmin,'--wait',...opts];
  return $`node ${AT} ${args}`.timeout(7200000).nothrow().then(r => { self.log(`[${t}] exit ${r.exitCode}: ` + r.stdout.slice(0, 600)); return r; }); };

// Правки после рецензии — ТОМУ ЖЕ агенту, отдельной задачей от ветки задачи; потом перемотать bd-<id> на bd-<id>-fixN
globalThis.fix = (t, n, agent = 'codex', opts = []) => { const id = P + t, br = 'bd-' + id + '-fix' + n;
  const common = ['--base','origin/bd-'+id,'--statement',`${SP}/st-${t}f${n}.md`,'--task-id',P+t+'-fix'+n,'--request-id',P+t+'-fix'+n+'-submit','--branch',br,'--effort','high','--setup','pnpm install --frozen-lockfile','--verify',verRoot,'--wait'];
  const who = agent === 'codex' ? ['--agent','codex','--model','gpt-6.1-sol','--repo',cl,'--worktree',`${WT}/tsb-${t}f${n}`] : ['--agent','glm','--model','glm-5.4','--repo',R,'--worktree',`${R}/.worktrees/${br}`];
  return $`node ${AT} ${['submit', ...who, ...common, ...opts]}`.timeout(7200000).nothrow().then(r => { self.log(`[${t} fix${n}] exit ${r.exitCode}: ` + r.stdout.slice(0, 400)); return r; }); };
// после accept --push:  git push origin origin/bd-<id>-fixN:refs/heads/bd-<id> && git push origin --delete bd-<id>-fixN

// Рецензент в фоне (claude-protocol:code-reviewer), база saas
globalThis.rv = (id, extra) => tools.Agent({description:`Рецензия ${id}`, subagent_type:'claude-protocol:code-reviewer', run_in_background:true, prompt:`Проверь задачу beads Telegram-support-bot-${id}: ветка bd-Telegram-support-bot-${id} (origin), база — ветка saas (НЕ main): диапазон origin/saas...origin/bd-Telegram-support-bot-${id}. Требования и решения — в задаче (bd show), разбор INVESTIGATION от 2026-12-11 и решения РЕШЕНО главнее. Рабочие копии в .worktrees/ не открывай — git show/diff по веткам. ${extra}
Подробный разбор с замечаниями R1, R2... запиши комментарием в задачу. Ведущему верни не больше 10 строк: вердикт, голова ветки, по строке на замечание R (с пометкой блокирующее или нет).`});

// Связки (junction) в папке: удалять можно, только если все ведут внутрь неё
globalThis.links = async (p) => { const w = p.replace(/\//g, '\\');
  const ls = (await $`cmd /c dir /AL /S ${w}`.env({ MSYS_NO_PATHCONV: '1' }).nothrow().text()).split('\n').filter(l => /JUNCTION|SYMLINK/.test(l));
  return { total: ls.length, outside: ls.filter(l => { const m = l.match(/\[(.*)\]/); return m && !m[1].toLowerCase().startsWith(w.toLowerCase()); }) }; };
'lead-helpers loaded';
