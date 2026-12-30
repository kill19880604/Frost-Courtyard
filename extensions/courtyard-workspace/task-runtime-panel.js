// Original Frost running-task panel: the row renderer/status/actions are extracted
// from workbench.js without changing their displayed meanings. The native host
// supplies scope-checked transport/navigation instead of the former ST drawer.
import {syncRows} from './list-rows.js';
import {renderDiagnosticsPanel} from './diagnostics-render.js';
import {getDesktopPrefs,isDesktopHost} from './desktop-shell.js';
export function createTaskRuntimePanel({body,button,bridge,alive,say,openOrigin,diagnosticActions={},goQQ}){
 const badge=document.createElement('span'),nav=document.createElement('span');nav.append(badge);
 const tasks={body,nav,tell:say};
 body.innerHTML='<div class="cw-task-tools"></div><div class="cw-desktop-status cw-task-tools"></div><div class="cw-task-list"></div><details class="cw-performance"><summary>运行与耗时记录</summary><div class="cw-performance-data"></div></details>';
    let taskValues = [], showFinished = false;
    tasks.body.querySelector('.cw-task-tools').append(button('显示已完成', 'clock-rotate-left', () => { showFinished = !showFinished; renderTasks(); }), button('刷新状态', 'rotate', async () => { try { await tasks.load(); } catch (error) { tasks.tell(error.message, true); } }));
    const stateNames = { queued: '排队中', running: '进行中', cancelling: '正在停止', done: '已完成', failed: '未完成', cancelled: '已取消' };
    const kindNames = { image: '配图', audio: '语音', text: '文字', search: '搜索', send: 'QQ 发送', compact: '压缩', gpu: '本机生成' };
    const time = ms => (Math.max(0, ms) / 1000).toFixed(1) + ' 秒';
    const duration = ms => ms < 100 ? Math.round(ms) + ' ms' : time(ms);
    const runningStates = new Set(['queued', 'running', 'cancelling']);
    const phaseLabel = phase => phase === '理解意图与生成回复' ? '生成回复' : phase;
    const taskList = tasks.body.querySelector('.cw-task-list');
    function mountTaskRow(initial) {
        const element = document.createElement('article');
        element.className = 'cw-task-row'; element.dataset.taskId = initial.id;
        const title = document.createElement('h3'), status = document.createElement('p');
        const phase = document.createTextNode(''), elapsed = document.createElement('span');
        elapsed.dataset.taskElapsed = initial.id;
        status.append(phase, elapsed);
        const error = document.createElement('p'); error.className = 'cw-task-error';
        const details = document.createElement('details'); details.className = 'cw-task-details';
        const summary = document.createElement('summary');
        const detailMeta = document.createElement('p'); detailMeta.className = 'cw-task-meta';
        const artifactList = document.createElement('ul'); artifactList.className = 'cw-task-artifact-list';
        const stepList = document.createElement('ul'); stepList.className = 'cw-task-step-list';
        const timing = document.createElement('p'); timing.className = 'cw-task-timing';
        summary.textContent = '任务详情与阶段耗时';
        details.append(summary, detailMeta, artifactList, stepList, timing);
        const diagBox = document.createElement('div'); diagBox.hidden = true;
        const actionsRow = document.createElement('div'); actionsRow.className = 'cw-inline-actions';
        let task = initial, last;
        const stop = button('停止此任务', 'square', async () => {
            try { await bridge('/api/tasks/cancel', { id: task.id }); }
            catch (failure) { tasks.tell(failure.message, true); }
        });
        const diagnose = button('诊断原因', 'sliders', async () => {
            diagnose.disabled = true;
            diagnose.setAttribute('aria-busy', 'true');
            try {
                const symptom = task.kind === 'audio' ? 'voice' : task.kind === 'image' ? 'drawing' : task.channel === 'qq' ? 'qq' : 'chat';
                const res = await bridge('/api/diagnostics/check',{symptom,taskId:task.id});
                renderDiagnosticsPanel({ container: diagBox, result: res, button, handlers:diagnosticActions, onError: msg => tasks.tell(msg, true) });
            } catch (failure) {
                tasks.tell(failure.message, true);
            } finally {
                diagnose.disabled = false;
                diagnose.removeAttribute('aria-busy');
            }
        }, 'cw-diag-btn');
        const back = button('返回所属会话', 'arrow-right', async () => {
            try {
                await openOrigin(task);
            } catch (failure) { tasks.tell(failure.message, true); }
        });
        actionsRow.append(stop, diagnose, back);
        element.append(title, status, error, details, actionsRow, diagBox);
        function update(value) {
            const signature = JSON.stringify(value);
            if (signature === last) return;
            last = signature; task = value;
            element.dataset.state = task.status;
            title.textContent = (kindNames[task.kind] || '任务') + ' · ' + task.label;
            const progressText = task.progress?.total > 0 ? ` · 第 ${task.progress.step}/${task.progress.total} 步` : '';
            const waitText = task.position ? ` · 排队第 ${task.position} 位` : task.waitReason ? ` · ${task.waitReason}` : '';
            phase.nodeValue = (task.channel === 'qq' ? 'QQ 会话' : '酒馆聊天') + ' · ' + stateNames[task.status] + ' · ' + phaseLabel(task.phase) + progressText + waitText + ' · ';
            elapsed.textContent = time(task.duration ?? Date.now() - task.created);
            error.hidden = !task.error; error.textContent = task.error || '';

            const metaParts = [];
            if (task.handoff) {
                const gpu = task.handoff;
                const gib = bytes => (bytes / 1024 ** 3).toFixed(1);
                metaParts.push(`显卡准备 ${duration(gpu.switchMs ?? gpu.waitMs)}，估计可用 ${gib(gpu.freeBytes)} GiB，目标 ${gib(gpu.preferredBytes)} GiB`
                    + (gpu.constrained ? '（显存偏紧）' : ''));
            }
            if (task.progress?.stepMs > 0) metaParts.push('上一步 ' + time(task.progress.stepMs));
            if (task.model?.modelId || task.model?.source) {
                const mDesc = [task.model.source, task.model.modelId, task.model.effort && task.model.effort !== 'auto' ? `思考 ${task.model.effort}` : ''].filter(Boolean).join(' / ');
                metaParts.push('实际模型：' + mDesc + (task.model.switchReason ? `（${task.model.switchReason}）` : ''));
            }
            if (Number.isInteger(task.totalSegments) && task.totalSegments > 0) {
                metaParts.push(`已送达：${task.sentCount ?? 0} / ${task.totalSegments} 段`);
            }
            if (task.parentTaskId) {
                metaParts.push('关联原任务分步重试');
            }
            detailMeta.hidden = !metaParts.length;
            detailMeta.textContent = metaParts.join(' · ');

            const artifacts = Array.isArray(task.artifacts) ? task.artifacts : [];
            artifactList.hidden = !artifacts.length;
            artifactList.replaceChildren(...artifacts.map(art => {
                const li = document.createElement('li');
                li.textContent = `${art.type === 'audio' ? '语音产物' : art.type === 'image' ? '图片产物' : '产物'} · ${art.label || art.url} · ${art.confirmedSent ? '已确认送达' : '已保留本地'}`;
                return li;
            }));

            const steps = Array.isArray(task.steps) ? task.steps : [];
            stepList.hidden = !steps.length;
            stepList.replaceChildren(...steps.map(step => {
                const li = document.createElement('li');
                li.className = 'cw-task-step';
                li.dataset.state = step.status;
                const labelEl = document.createElement('span');
                const attemptText = step.attempt > 1 ? `（第 ${step.attempt} 次）` : '';
                const deliveredText = step.confirmedSent ? ' · 已确认送达' : '';
                labelEl.textContent = `${step.label || step.kind} · ${stateNames[step.status] || step.status}${attemptText}${deliveredText}${step.error ? `：${step.error}` : ''}`;
                li.append(labelEl);
                if (['failed', 'cancelled'].includes(step.status) && step.retryable !== false && !step.confirmedSent) {
                    const retryBtn = button('重试此步骤', 'rotate', async () => {
                        retryBtn.disabled = true;
                        retryBtn.setAttribute('aria-busy', 'true');
                        try {
                            await bridge('/api/tasks/retry-step', { taskId: task.id, stepId: step.id });
                            tasks.tell(`已启动「${step.label || step.kind}」分步重试。`);
                        } catch (failure) {
                            tasks.tell(failure.message, true);
                        } finally {
                            retryBtn.disabled = false;
                            retryBtn.removeAttribute('aria-busy');
                        }
                    });
                    li.append(retryBtn);
                }
                return li;
            }));

            const timingText = [
                task.firstTokenMs !== undefined ? '首段文字 ' + time(task.firstTokenMs) : '',
                ...(task.phases || []).filter(p => p.ms > 0).map(p => phaseLabel(p.name) + ' ' + duration(p.ms)),
            ].filter(Boolean).join(' · ');
            timing.hidden = !timingText;
            timing.textContent = timingText ? '耗时：' + timingText : '';
            if (task.speechMs) {
                const { prepare, load, render, encode } = task.speechMs;
                timing.hidden = false;
                const speech = document.createElement('span');
                speech.style.display = 'block';
                speech.textContent = `语音明细 · 等待依赖 ${duration(prepare)} · 加载权重 ${duration(load)} · 合成 ${duration(render)} · 编码 ${encode} ms`;
                timing.append(speech);
            }

            details.hidden = !metaParts.length && !artifacts.length && !steps.length && timing.hidden;
            stop.hidden = !task.cancellable || !['running', 'queued'].includes(task.status);
            diagnose.hidden = !['failed', 'queued'].includes(task.status) && !task.waitReason;
            back.hidden = !task.origin && task.channel !== 'qq';
            back.querySelector('span').textContent = task.origin ? '返回所属会话' : '查看 QQ 会话';
        }
        return { element, update };
    }
    function renderTasks() {
        const running = taskValues.filter(t => runningStates.has(t.status));
        const badge = tasks.nav.querySelector('span'), label = '任务与运行' + (running.length ? ' · ' + running.length : '');
        if (badge.textContent !== label) badge.textContent = label;
        if (!alive()) return;
        const visible = showFinished ? taskValues : running;
        syncRows(taskList, visible, task => task.id, mountTaskRow);
        if (!visible.length) taskList.textContent = showFinished ? '暂无任务记录。' : '暂无运行中的任务。';
    }

 let request,disposed=false,observed=false;
 async function loadTasks(){
   const result=await bridge('/api/tasks');if(!alive()||disposed)return;taskValues=result.tasks;renderTasks();
   const perf=result.performance??{};tasks.body.querySelector('.cw-performance-data').textContent='协调服务运行 '+time(perf.uptimeMs??0)+' · 内存 '+(perf.rssMB??'未知')+' MB · 事件循环 P95 '+(perf.eventLoopP95Ms??'未知')+' ms';
   if(result.startup){const log=document.createElement('p');log.textContent='最近启动 '+new Date(result.startup.at).toLocaleString('zh-CN')+' · '+result.startup.entries.map(e=>({gateway:'套餐连接',sillytavern:'聊天',native:'聊天',comfyui:'绘图',voice:'语音',qq:'协调服务'})[e.service]+' '+time(e.ms)+' '+({reused:'复用进程',starting:'启动中',ready:'已就绪'})[e.state]).join(' / ');tasks.body.querySelector('.cw-performance-data').append(log);}
   const desktop=await bridge('/api/desktop?main=');if(!alive()||disposed)return;const prefs=isDesktopHost()?await getDesktopPrefs():null;if(!alive()||disposed)return;
   const panel=tasks.body.querySelector('.cw-desktop-status'),last=desktop.last,mainText=isDesktopHost()?(prefs?.closeToTray!==false?'桌面应用 · 关闭最小化托盘':'桌面应用 · 关闭直接退出'):'本机原生隔离窗口';
   const s=document.createElement('span');s.textContent=[mainText,'QQ '+(desktop.qq==='在线'?'在线':'未连接'),'绘图 '+(desktop.drawingOnline?'就绪':'休眠'),'语音 '+(desktop.voiceOnline?'就绪':'休眠')].join(' · ');panel.replaceChildren(s);
   if(desktop.qq!=='在线')panel.append(button('检查 QQ','arrow-right',goQQ));
   if(last&&(last.failed||last.pending)){const info=document.createElement('details'),title=document.createElement('summary');title.textContent='查看上次退出结果';info.append(title,(last.failed?'退出未完成':'已退出')+' · 待核对发送 '+(last.pending??'未知')+' · 草稿 '+(last.drafts??'未知')+' · '+time(last.durationMs));panel.append(info);}
   if(!observed){observed=true;tasks.tell('已连接本机任务服务。');}
 }
 tasks.load=()=>request??=loadTasks().finally(()=>{request=null;});
 const poll=setInterval(()=>{if(!disposed&&alive()&&!document.hidden)void tasks.load().catch(e=>{if(alive())tasks.tell(e.message,true);});},1000);
 const timer=setInterval(()=>{if(disposed||!alive()||document.hidden)return;const byId=new Map(taskValues.map(t=>[t.id,t]));for(const e of taskList.querySelectorAll('[data-task-elapsed]')){const t=byId.get(e.dataset.taskElapsed);if(t&&!t.finished)e.textContent=time(Date.now()-t.created);}},1000);
 return {load:tasks.load,dispose(){disposed=true;clearInterval(timer);clearInterval(poll);}};
}
