// Shared by the CLI, MCP and the offline compiler. This module has no
// authority to approve a delivery. It only describes where a runner stops.
export const destinationRisk = 'external delivery';
const actions = ['steps','requirements','checks','gaps'];
const reserved = /^DELIVERY_DESTINATION_(?:S|W|R|C|G|H)\d+$/i;

const englishAction = /\b(?:send|resend|forward|deliver|distribute|upload|publish|post|broadcast|dispatch|notify|share|e-?mail|message|dm|submit|push)\b/gi;
const target = /\b(?:recipient|webhook|endpoint|channel|group|chat|room|contact|mailbox|slack|teams|discord|telegram|wechat|weixin|server|remote|repository|bucket|cloud|inbox|audience|destination|publicly)\b|https?:\/\/|[\w.+-]+@[\w.-]+|[#@][\w-]+/i;
const command = /\b(?:git\s+push|(?:npm|pnpm|yarn|cargo)\s+publish|gh\s+release\s+create|(?:curl|wget|http)\b[^\n]{0,160}\b(?:post|upload-file)|(?:call|trigger|invoke|fire)\s+(?:the\s+|a\s+)?webhook)\b|\bpost\s+https?:\/\/|(?:调用|触发|请求)该?\s*(?:webhook|回调地址|群机器人)/i;
const button = /(?:\b(?:click|press|tap|hit|choose|select|use|push)\s+(?:(?:on|the)\s+){0,2}|点击|按下|选择)["'“‘「【\[]?$/i;
const localOnly = /^(?:to (?:the )?(?:back|front|printer|clipboard|desktop|trash|recycle bin|local (?:disk|drive|folder))\b|(?:a |the )?(?:key(?:s|stroke)?|keyboard shortcut|signal|event|hotkey|keypress|mouse click|tab key)\b|backwards?\b)/i;
const configuration = /^(?:[- ]?(?:process(?:ing)?|production|install|build hook|effect)\b|(?:address|field|settings?|preferences?|speed|limits?|size limit|status|history|format|template|account|options?|permissions?|preview|queue|folder|directory|path|quality|server|port|protocol|editor|date|time|completed?|failed|successful|button (?:colou?r|size|settings?))\b)/i;
const negative = /(?:\b(?:do not|don't|never|cannot|can't|will not|no need to|avoid|without|disable|cancel|prevent|not)\s+(?:(?:actually|automatic|automatically|ever)\s+)?|(?:不|不要|禁止|切勿|取消)\s*)$/i;
const noun = /\b(?:edit|change|set|enter|type|fill|copy|rename|check|show|hide|open|preview|read|your|an?|the|new|draft|enable|toggle|incoming|receive|received|is)\s+(?:(?:the|your|a|an|automatic)\s+)?$/i;
const directive = /(?:^|[.,:;!?。！？、，：]\s*|\b(?:please|and|then|next|now|also|to|can|should|must|will|just|finally|directly)\s+)(?:\s*[-*•]?\s*)$/i;
const chineseAction = /(?:群发|转发|推送|投递|发往|发给|发至|发到|发出|发送|发(?:一条|一封|一份|个|条|封|份)?(?:消息|信息|邮件|通知|报告|日报|周报|报表|文件|图片|链接)|传给|传到|上传|上载|发布|寄给|寄往|分享(?:至|到|给|[^，。！？\n]{1,25}(?:到|给|至)(?:群|频道|邮箱|团队|用户|客户|朋友|同事))|分发|私信|提交给|提交到|投放到|通知(?:群|频道|客户|用户|收件人))/g;

// Field names and visible recipients alone are evidence, never actions.
// Keep surrounding context bounded even for a long untrusted paragraph.
export function isDelivery(text) {
  if (typeof text !== 'string') return false;
  const value = text.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g,'');
  if (command.test(value)) return true;
  for (const match of value.matchAll(englishAction)) {
    const before = value.slice(Math.max(0,match.index-72),match.index);
    const start = match.index + match[0].length;
    const tail = value.slice(start,start+180).trimStart().replace(/^["'”’」】\]]\s*/,'');
    if (negative.test(before) || localOnly.test(tail)) continue;
    const verb = match[0].toLowerCase();
    if (verb === 'forward' && (/\b(?:go|move|step|fast|navigate|skip)\s*$/i.test(before) ||
        /^(?:arrow|navigation|to (?:the )?next (?:page|screen|slide|step))\b/i.test(tail))) continue;
    const outgoingObject = /^(?:status (?:report|update)|account (?:report|summary)|folder (?:to|via)|settings (?:to|via)|address (?:to|via))\b/i.test(tail);
    if (configuration.test(tail) && !outgoingObject) continue;
    if (button.test(before)) return true;
    if (/^[:=]/.test(tail) || noun.test(before)) continue;
    if (verb === 'push' && !target.test(tail) && !/^(?:origin|upstream|commits?|changes?|tags?|branch)\b/i.test(tail)) continue;
    if (/^(?:send|resend|upload|publish|deliver|distribute|broadcast|dispatch)$/.test(verb)) return true;
    if (target.test(tail) || /^(?:\S+\s+){0,5}(?:to|via|with|into|on)\s+\S/i.test(tail)) return true;
    if (directive.test(before) && (tail || /^(?:share|submit|post|forward)$/i.test(verb))) return true;
  }
  if (/^(?:分享|转发)[。！!]?$/u.test(value.trim()) ||
      /(?<!不要|禁止|取消|切勿)(?:点击|单击|按下|轻触|选择|点按)\s*[“「『"'【]?分享[”」』"'】]?(?:按钮)?(?:$|[。！!，,\s])/u.test(value)) return true;
  for (const match of value.matchAll(chineseAction)) {
    const left = value.slice(Math.max(0,match.index-20),match.index);
    const right = value.slice(match.index+match[0].length,match.index+match[0].length+30);
    if (/(?:不要|无需|禁止|切勿|停止|阻止|别|取消|不|从未|尚未|避免|关闭|不允许|勿|未|已|禁用)(?:直接|自动|实际|再)?\s*$/.test(left)) continue;
    if (/^(?:键盘|按键|快捷键|信号|事件|开关|地址|进度|区域|窗口|界面|配置|到本地|到打印机|到底层|到背面|速度|速率|限制|设置|时间|日期|文件大小限制|状态(?!报告|更新)|历史|队列|失败|成功|完成|者|人(?:姓名|地址|设置)?(?:$|[:：])|按钮的|预览|权限|记录|选项)/.test(right)) continue;
    if (/(?:启用|禁用|打开|关闭|配置|设置)(?:消息|自动|邮件)?$/.test(left) && !/^(?:至|到|给)/.test(right)) continue;
    return true;
  }
  return /\b(?:put|drop)\b[^\n.]{0,80}\b(?:in|into|on) (?:the |a |selected |current )*(?:channel|chat|room|group|server|cloud|bucket)\b|(?:向|在|往|给)[^，。\n]{0,24}(?:群|频道|聊天|房间)[^，。\n]{0,6}(?:分享|发|传)/i.test(value);
}

const field = /^(?:selected\s+|current\s+)?(?:room|chat(?: room)?|group(?: chat)?|(?:slack |teams |discord )?channel|conversation|recipients?(?: address)?|contact|addressee|to|cc|bcc|e-?mail(?: recipient| address)?|mail to|send to|post to|upload to|publish to|destination|webhook(?: url)?|(?:api |remote )?(?:endpoint|server)|(?:目标|当前|已选|选中|邮件)?(?:群聊|群组|群|聊天室|会话|频道|收件人|接收人|接收方|联系人|收件地址|收件邮箱|抄送|密送|发送到|发送至|投递目标|目标地址|发送地址|远端地址|服务器|回调地址|机器人地址|目标频道))$/i;

export const destinationField = name => field.test(name.trim());

function selections(frame) {
  const values = new Map();
  const readings = [frame.ocr?.text, frame.observation !== frame.preview && frame.observation];
  for (const reading of readings) {
    if (!reading) continue;
    for (const row of reading.split(/\r?\n/)) {
      const pair = /^\s*([^:：=]{1,48})\s*[:：=]\s*(.*)$/u.exec(row);
      if (!pair || !destinationField(pair[1])) continue;
      const value = pair[2].trim();
      const label = pair[1].trim();
      const unclear = !value || value.length > 160 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|[?…]|\.{3}|redacted|hidden|unknown|unreadable|not selected|^(?:none|null|n\/a|select|choose|未选择|请选择|未知|不清楚|不可读|已隐藏)|\s+(?:or|and|\/)\s+|[,;，；、|]|或|[*]{2,}/i.test(value);
      // Webhook paths, query strings and credentials can be capability URLs.
      const secret = /(?:token|password|secret|credential|api[_-]?key)\s*[:=]|https?:\/\/(?:[^/\s]+@|[^/\s]+\/\S+)|[?#].*=|(?:密钥|令牌|密码)/i.test(value);
      const conflicting = values.has(value) && values.get(value).toLowerCase() !== label.toLowerCase();
      const multiple = !/^https?:\/\//i.test(value) && /[\/&]/.test(value);
      values.set(unclear || secret || conflicting || multiple ? null : value,label);
    }
  }
  return values;
}

function evidenceIn(frames) {
  const candidates = frames.filter(f=>f.values.size);
  const values = new Set(candidates.flatMap(f=>[...f.values.keys()]));
  const certain = candidates.length === 1 && values.size === 1 && !values.has(null);
  const single = certain ? candidates[0] : null;
  const observedValue = single ? values.values().next().value : null;
  const controlRef = candidates.find(f=>f.sendControl)?.id;
  return {
    ...(controlRef && {controlRef}),
    status: certain ? 'observed' : !candidates.length ? 'missing' :
      candidates.length > 1 && values.size > 1 && !values.has(null) ? 'changed' : 'ambiguous',
    observedValue,
    observedField:single ? single.values.get(observedValue) : null,
    evidenceRef:single?.id ?? null,
    timestampSec:single?.timestampSec ?? null,
    evidenceRefs:candidates.map(f=>f.id)
  };
}

function activatesDelivery(text, scope) {
  if (isDelivery(text)) return true;
  // A generic action only inherits delivery semantics when the same
  // screenshot contains both a destination field and an outbound button.
  return !!scope.controlRef &&
    /^(?:(?:click|tap|press|hit)\s+(?:the\s+)?(?:enter|return|confirm|ok|selected button|button)|(?:点击|按下|轻触)(?:这个按钮|按钮|确认|确定|回车键?))[.!。！]?$/i.test(text.trim());
}

const slotPrefix = 'DELIVERY_DESTINATION_';
export function destinationSlot(p) {
  return p.kind === 'destination' || reserved.test(p.name);
}

// Derive both JSON layers from source and observations. Call again after
// visual analysis and after merging the model excerpts. Never accept gate
// policy, a chosen value, or a permission flag from the model.
export function bindDestinations(recipe, {legacy = false} = {}) {
  const frames = (recipe.visualEvidence || []).map(f=>({
    id:f.id,timestampSec:f.timestampSec,values:selections(f),
    sendControl:/^(?:Buttons?|按钮)\s*[:：][^\n]*(?:\b(?:send|post|upload|publish|share|forward)\b|发送|上传|发布|转发|分享)/im.test(f.observation || '')
  }));
  const byId = new Map(frames.map(f=>[f.id,f]));
  const all = evidenceIn(frames), missing = evidenceIn([]);
  const bySource = new Map(), bySegment = new Map();
  for (const part of recipe.segments || []) {
    const scope = evidenceIn(part.refs.map(id=>byId.get(id)).filter(Boolean));
    bySegment.set(part.id,scope);
    // Carrying a condition over to another segment does not move its origin.
    for (const id of part.refs) if (id.startsWith('S') && !bySource.has(id)) bySource.set(id,scope);
  }
  const slots = new Map(), sources = new Map(), used = new Set();
  const gate = (name,scope)=>{
    const parameter = slotPrefix + name;
    slots.set(parameter,{name:parameter,kind:'destination',required:true,sensitive:true});
    return {kind:'destination',policy:'confirm-or-stop',parameter,...scope};
  };
  const steps = recipe.steps.map(step=>{
    const {confirmationGate:ignored,...base} = step;
    const id = 'S'+step.id;
    const scope = recipe.segments ? bySource.get(id) || missing : all;
    if (!activatesDelivery(step.text,scope) || (step.role === 'heading' && /^(?:publish|post|upload|share|send)$/i.test(step.text))) return base;
    const confirmationGate = gate(id,scope);
    sources.set(id,confirmationGate);
    const risks = [...new Set([...base.risks,destinationRisk])];
    return {...base,risks,confirmationGate,requiresConfirmation:true};
  });
  const result = {...recipe,steps};
  if (recipe.workflow) {
    const workflow = {...recipe.workflow}, hazards = new Set(workflow.hazards);
    for (const key of actions) {
      workflow[key] = workflow[key].map((item,i)=>{
        const {confirmationGate:ignored,...base} = item;
        const origin = item.modelRefs || item.refs;
        const cited = origin.filter(id=>sources.has(id));
        const scope = recipe.segments ? bySegment.get(item.segmentId) || missing : all;
        if (!activatesDelivery(item.text,scope) && !(key === 'steps' && cited.length)) return base;
        const reuse = key === 'steps' && cited.length === 1 && !used.has(cited[0]);
        const name = reuse ? cited[0] : ({steps:'W',requirements:'R',checks:'C',gaps:'G'})[key]+(i+1);
        used.add(name);
        const confirmationGate = gate(name,scope);
        const refs = [...new Set([...origin,...scope.evidenceRefs])];
        if (refs.length > 50) throw new Error('Too many delivery references. Use a shorter excerpt.');
        hazards.add(item.text);
        const {linkedReading,modelRefs,...plain} = base;
        return {...plain,confirmationGate,requiresConfirmation:true,refs,
          ...(scope.evidenceRefs.length && {modelRefs:[...origin]}),
          ...(scope.evidenceRef && {linkedReading:scope.evidenceRef})};
      });
    }
    workflow.hazards = [...hazards];
    result.workflow = workflow;
  }
  if (recipe.hostReview) {
    result.hostReview = recipe.hostReview.map((item,i)=>{
      const {confirmationGate:ignored,requiresConfirmation:flag,...base} = item;
      if (!isDelivery(item.text)) return base;
      const scoped = item.refs.map(id=>byId.get(id)).filter(Boolean);
      return {...base,confirmationGate:gate('H'+(i+1),evidenceIn(scoped)),requiresConfirmation:true};
    });
  }
  if (recipe.brief) {
    const evidence = recipe.brief.evidence.map(row=>{
      const {confirmationGate:ignored,...base} = row;
      const current = sources.get(row.id);
      return current ? {...base,risks:steps[Number(row.id.slice(1))-1].risks,confirmationGate:current,requiresConfirmation:true} : base;
    });
    result.brief = {...recipe.brief,evidence};
  }
  result.parameters = [...recipe.parameters.filter(p=>!destinationSlot(p)),...slots.values()];
  // Static requirements only. Never export a live ID, grant, digest or
  // previously approved account as part of the authorization contract.
  delete result.runtimePolicy;
  if (slots.size) {
    result.risk = 'high';
    if (!legacy) result.runtimePolicy = {
      protocol:'video2skill/action-v1', origin:'tutorial', confirmation:'per-action',
      singleUse:true, onMismatch:'stop', onUnavailable:'stop',
      bind:['accountId','sessionId','bindingId','conversationId','destinationId','destinationName',
        'operation','slot','payloadDigest','byteLength','fileName','replyTo','requestId','expiresAt']
    };
  }
  return result;
}
