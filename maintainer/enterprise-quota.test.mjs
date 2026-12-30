import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSource, patchSource, inspectRspackModules } from '../bin/patch-codex-quota-card.mjs';

const rspackChunk = body => `export const __webpack_modules__={${body}};`;
const rspackSource = rspackChunk('unrelated(e,t,n){function card(){return "unrelated"}},fixture(e,t,n){var state=n("state"),auth=n("auth"),style=n("style"),monthly=n("monthly"),windows=n("windows"),policy=n("policy-wrapper");function card(p){void`codex-quota-card-patch:v7`;let{data:r}=(0,state.read)(state.atom),d=void 0===r?null:r,w=(0,windows.map)(d);return(0,j.jsx)("div",{className:(0,style.merge)("w-full",p.className)})' + ' '.repeat(5000) + '}function gate(p){return "chatgpt"!==(0,auth.read)().authMethod?null:(0,j.jsx)(card,{className:p.className})}function sidebar(){return(0,j.jsx)(gate,{},"usage-alert")}function floating(){return(0,j.jsx)("div",{className:"pointer-events-none fixed left-[var(--padding-row-x)]",children:(0,j.jsx)(gate,{className:"pointer-events-auto"})})}}');
const rspackDependencies = inspectRspackModules(rspackChunk('"policy-wrapper"(e,t,n){var p=n("plans")},plans(e,t,n){let plans=["business","enterprise","edu"];function policy(p){return null!=p&&plans.includes(p)}n.d(t,{enterprise:()=>policy})},monthly(e,t,n){function monthly(p){let{accountId:a,enabled:b,isPolling:c}=p,d=void 0===c||c,v=!!d&&time.D.ONE_MINUTE;return query({endpoint:"/accounts/{account_id}/spend-controls/current-user/monthly-usage",refetchInterval:v})}n.d(t,{query:()=>monthly})},windows(e,t,n){function map(p){let x=entries(p).find(e=>null==e.limitName);return[{usedPercent:x.snapshot.primary.usedPercent,windowMinutes:300,resetsAt:null}]}n.d(t,{map:()=>map})}'));
const rspackContext = { rspackModules: rspackDependencies };

test('Rspack模块作用域、间接企业判定、Monthly和收起态挂载通过等长应用及再次检查', () => {
  const result = patchSource(rspackSource, rspackContext);
  assert.equal(result.status, 'patched');
  assert.equal(Buffer.byteLength(result.source), Buffer.byteLength(rspackSource));
  const inspected = analyzeSource(result.source, rspackContext);
  assert.equal(inspected.status, 'already-patched');
  assert.equal(inspected.mountContract.collapsedMountDisabled, true);
  assert.equal(inspected.aliases.enterprisePlanPredicate, '(0,n("plans").enterprise)');
  assert.equal(inspected.aliases.monthlyQuotaQuery, '(0,monthly.query)');
  assert.ok(result.source.includes('function card(){return "unrelated"}'));
  assert.ok(!result.source.includes('export{'));
  for (const plan of ['enterprise', 'free']) {
    const calls = [];
    const render = new Function('state', 'auth', 'style', 'monthly', 'windows', 'n', 'j', inspected.component.text + ';return card;');
    const jsx = (type, props) => ({ type, ...props });
    const card = render({ atom: {}, read: () => ({ data: { plan_type: plan, account_id: 'fixture-account' } }) }, { read: () => ({}) }, { merge: (...values) => values.join(' ') }, { query: options => { calls.push(options); return { data: { effective_monthly_limit: { limit: 100 }, current_month_usage: 25 } }; } }, { map: () => [] }, id => { assert.equal(id, 'plans'); return { enterprise: value => ['business', 'enterprise', 'edu'].includes(value) }; }, { jsx, jsxs: jsx });
    assert.match(JSON.stringify(card({})), plan === 'enterprise' ? /Monthly/ : /Weekly/);
    assert.deepEqual(calls, [{ accountId: 'fixture-account', enabled: plan === 'enterprise' }]);
  }
});

test('Rspack拒绝不可达企业依赖、冲突模块副本与重复Monthly导出', () => {
  const withoutLink = rspackDependencies.map(m => m.id === 'policy-wrapper' ? { ...m, imports: [] } : m);
  assert.throws(() => patchSource(rspackSource, { rspackModules: withoutLink }), /企业账户/);
  const monthly = rspackDependencies.find(m => m.id === 'monthly');
  assert.throws(() => patchSource(rspackSource, { rspackModules: [...rspackDependencies, inspectRspackModules(rspackChunk(`monthly(e,t,n){${monthly.text.replace("query:()=>monthly", "other:()=>monthly")}}`))[0]] }), /Rspack 导出/);
  assert.throws(() => patchSource(rspackSource, { rspackModules: rspackDependencies.map(m => m.id === 'monthly' ? inspectRspackModules(rspackChunk(`monthly(e,t,n){${m.text.replace("query:()=>monthly", "query:()=>monthly,other:()=>monthly")}}`))[0] : m) }), /顶层导出/);
});

const plans = ['business', 'enterprise', 'enterprise_cbp_usage_based', 'edu', 'hc'];
const policyModule = 'function policy(p){return p!=null&&managed.includes(p)}var managed;function init(){managed=[`business`,`enterprise`,`enterprise_cbp_usage_based`,`edu`,`hc`]}export{policy as enterprisePolicy};';
const context = { sourcePath: 'assets/card.js', moduleSources: new Map([['assets/plans.js', { text: policyModule }]]) };
const source = 'import{v as monthly}from"./crseajay.js";import{enterprisePolicy as managedPlan}from"./plans.js";function card(p){void`codex-quota-card-patch:v7`;let{data:r}=dataHook(atom),d=r===void 0?null:r,b=entries(d).find(x=>x.limitName==null),w=buckets({entry:b,keyPrefix:`sidebar-quota-card`});return(0,j.jsx)(`div`,{className:merge(`w-full`,p.className)})' + ' '.repeat(5000) + '}function gate(p){let{authMethod:a}=auth();return(0,j.jsx)(card,{className:p.className})}function sidebar(){return(0,j.jsx)(gate,{},`usage-alert`)}';

function render(patched, plan, email = 'member@example.test') {
  const component = analyzeSource(patched, context).component;
  const calls = [];
  const factory = new Function('dataHook', 'atom', 'auth', 'monthly', 'entries', 'buckets', 'managedPlan', 'j', 'merge', component.text + ';return card;');
  const jsx = (type, props) => ({ type, ...props });
  const card = factory(() => ({ data: { plan_type: plan, account_id: 'fixture-account' } }), {}, () => ({ email }), opts => { calls.push(opts); return { data: { effective_monthly_limit: { limit: 100 }, current_month_usage: 25 } }; }, () => [], () => [], p => p != null && plans.includes(p), { jsx, jsxs: jsx }, (...x) => x.join(' '));
  return { text: JSON.stringify(card({})), calls };
}

test('企业套餐使用Monthly，不依赖邮箱；个人套餐和未知套餐不查询月额度', () => {
  const patched = patchSource(source, context).source;
  for (const plan of plans) {
    const result = render(patched, plan);
    assert.match(result.text, /Monthly/);
    assert.doesNotMatch(result.text, /Weekly/);
    assert.deepEqual(result.calls, [{ accountId: 'fixture-account', enabled: true }]);
  }
  for (const plan of ['free', 'plus', 'pro', 'team', null, undefined, 'unknown']) {
    const result = render(patched, plan, 'member@shopee.com');
    assert.match(result.text, /Weekly/);
    assert.doesNotMatch(result.text, /Monthly/);
    assert.equal(result.calls[0].enabled, false);
  }
  assert.equal(Buffer.byteLength(patched), Buffer.byteLength(source));
  assert.equal(analyzeSource(patched, context).status, 'already-patched');
});

test('原生企业判定依赖缺失、重复、个人套餐污染或不可达时拒绝补丁', () => {
  const invalid = [
    { ...context, moduleSources: new Map() },
    { ...context, moduleSources: new Map([['assets/plans.js', { text: policyModule.replace('`business`', '`free`') }]]) },
  ];
  for (const ctx of invalid) assert.throws(() => patchSource(source, ctx), /企业账户/);
  assert.throws(() => patchSource(source.replace('enterprisePolicy as managedPlan', 'enterprisePolicy as managedPlan,enterprisePolicy as duplicate'), context), /企业账户/);
  assert.throws(() => patchSource(source.replace('enterprisePolicy as managedPlan', 'other as managedPlan'), context), /企业账户/);
});

test('旧邮箱版v8进入upgrade-ready，新版契约遭篡改时明确拒绝', () => {
  const patched = patchSource(source, context).source;
  const legacy = patched.replace('void`codex-quota-enterprise-plan:v1`;', '').replace(/managedPlan\((\$q\d+)\?\.plan_type\)/, '(`member@shopee.com`).endsWith(`@shopee.com`)');
  // One domain anchor, as in the previous generation.
  const old = legacy.replace('`member@shopee.com`', '`member`');
  assert.equal(analyzeSource(old, context).status, 'upgrade-ready');
  const upgraded = patchSource(old, context).source;
  assert.equal(analyzeSource(upgraded, context).status, 'already-patched');
  assert.equal(Buffer.byteLength(upgraded), Buffer.byteLength(old));
  assert.throws(() => analyzeSource(patched.replace('?.plan_type', '?.email'), context), /企业账户/);
});

const localPolicy = policyModule.replace('policy(p)', 'managedPlan(p)').replace('export{policy as enterprisePolicy};', '');
const localSource = source.replace('import{enterprisePolicy as managedPlan}from"./plans.js";', localPolicy);

test('新版同分包企业判定保持可达、等长与企业/个人分流', () => {
  const patched = patchSource(localSource, { ...context, moduleSources: new Map() }).source;
  assert.equal(Buffer.byteLength(patched), Buffer.byteLength(localSource));
  assert.equal(analyzeSource(patched, context).status, 'already-patched');
  assert.match(render(patched, 'enterprise').text, /Monthly/);
  assert.match(render(patched, 'plus').text, /Weekly/);
});

test('同分包企业判定拒绝嵌套作用域、局部套餐列表、重复和个人套餐污染', () => {
  for (const policy of [
    `function hidden(){${localPolicy}}`,
    `const hidden=()=>{${localPolicy}};`,
    localPolicy.replace('var managed;', '').replace('managed=[', 'let managed=['),
    localPolicy.replace('`business`', '`free`'),
    localPolicy + localPolicy.replaceAll('managedPlan', 'duplicate').replaceAll('managed', 'other'),
  ]) {
    assert.throws(() => patchSource(localSource.replace(localPolicy, policy), context), /企业账户/);
  }
  assert.throws(() => patchSource(source + localPolicy, context), /企业账户/);
});
