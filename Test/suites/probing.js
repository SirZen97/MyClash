'use strict';

const { withOptions } = require('../lib/options');

/**
 * 单独校验本分支的主动测速与分流菜单，避免与上游通用开关用例交叠。
 *
 * @param {object} h 测试执行器
 * @param {object} api 已加载的脚本接口
 * @param {object} fx 订阅夹具
 * @param {object} script 待测脚本及其支持的策略组与地区
 */
function runProbingTests(h, api, fx, script) {
  h.section('集成测试 · 节点测速与分流菜单');
  const { meta } = script;
  const isFullMihomo = script.file === 'Script/mihomoScript.js';

  // 为每个地区提供匹配节点，覆盖上游新增且默认关闭的地区。
  const buildWithAllRegions = () => {
    const cfg = fx.typicalSubscription();
    // 每个样例使用独立地址，避免被按节点内容去重。
    for (const [index, name] of meta.regions.entries()) {
      cfg.proxies.push({ ...cfg.proxies[1], name: `${name} 测速样例`, server: `probe-${index}.example.com` });
    }
    const options = Object.fromEntries(meta.regions.map((name) => [name, true]));
    return withOptions(api, options, () => api.main(cfg));
  };

  if (meta.smart) {
    h.test('Concord 不生成或引用自动选择组', () => {
      const groups = api.main(fx.typicalSubscription())['proxy-groups'];
      for (const group of groups) {
        h.assert(group.type !== 'url-test', group.name);
        h.assert(![group.name, ...group.proxies].some((name) => /(^|-)自动选择$/.test(name)), group.name);
      }
    });
    h.test('Smart 组每 60 秒主动探测，低倍率组默认选中 Smart', () => {
      const groups = buildWithAllRegions()['proxy-groups'];
      const lowRate = groups.find((g) => g.name === '低倍率节点');
      const smart = groups.find((g) => g.name === '低倍率节点-智能选择');
      h.assertEqual(lowRate.proxies[0], '低倍率节点-智能选择');
      h.assertEqual(smart.type, 'smart');
      h.assertDeep(smart.proxies, ['🇯🇵 日本 0.3x 流量', '🇭🇰 0.5倍 香港'], 'Smart 组应只含低倍率节点');
      h.assertDeep(smart.proxies, lowRate.proxies.slice(1), 'Smart 组与手动组的节点应一致');
      for (const name of meta.regions) {
        h.assert(
          groups.some((g) => g.name === `${name}-智能选择` && g.type === 'smart'),
          `${name} 应生成 Smart 组`,
        );
      }
      for (const group of groups.filter((g) => g.type === 'smart')) {
        h.assertEqual(group.interval, 60, group.name);
        h.assertEqual(group.lazy, false, group.name);
      }
    });
    return;
  }

  h.test('生成节点自动选择组=true → 自动选择子组紧跟手动组并默认选中', () => {
    const groups = api.main(fx.minimalSubscription())['proxy-groups'];
    const manualGroupName = isFullMihomo ? '高倍率节点' : '香港';
    const idx = groups.findIndex((g) => g.name === manualGroupName);
    h.assert(idx >= 0, `应生成${manualGroupName}组`);
    h.assertEqual(groups[idx].type, 'select');
    const auto = groups[idx + 1];
    h.assertEqual(auto.name, `${manualGroupName}-自动选择`);
    h.assertEqual(groups[idx].proxies[0], auto.name);
    h.assertEqual(auto.type, 'url-test');
    h.assertEqual(auto.interval, 600, auto.name);
    h.assertEqual(auto.lazy, true, auto.name);
  });

  h.test('关闭自动选择子组并隐藏节点组时仍保留原有测速方式', () =>
    withOptions(api, { 生成节点自动选择组: false, 隐藏节点手动选择组: true }, () => {
      const groups = api.main(fx.typicalSubscription())['proxy-groups'];
      h.assert(!groups.some((g) => g.name.endsWith('-自动选择')), '不应有自动选择子组');
      h.assertEqual(groups.find((g) => g.name === '高倍率节点').type, 'select');
      for (const name of ['香港', '低倍率节点']) {
        const group = groups.find((g) => g.name === name);
        h.assertEqual(group.type, isFullMihomo ? 'url-test' : 'select', name);
        h.assertEqual(group.hidden, true, name);
        if (group.type === 'url-test') {
          h.assertEqual(group.interval, 60, name);
          h.assertEqual(group.lazy, false, name);
        }
      }
    }),
  );

  if (isFullMihomo) {
    h.test('合并订阅后，地区和低倍率组保留主动测速，分流菜单使用完整组名', () =>
      withOptions(api, { 合并订阅时区分节点组: true }, () => {
        const out = api.main(fx.typicalSubscription(), '  机场-A  ');
        const groups = new Map(out['proxy-groups'].map((g) => [g.name, g]));
        for (const name of ['香港-机场-A', '低倍率节点-机场-A']) {
          const group = groups.get(name);
          h.assert(group, `应生成${name}`);
          h.assertEqual(group.type, 'url-test', name);
          h.assertEqual(group.interval, 60, name);
          h.assertEqual(group.lazy, false, name);
          h.assert(!groups.has(`${name}-自动选择`), name);
          for (const parent of ['默认代理', 'AI', '漏网之鱼', 'GLOBAL']) {
            h.assert(groups.get(parent).proxies.includes(name), `${parent} 应包含${name}`);
          }
        }
        h.assertEqual(groups.get('AI')['default-selected'], '美国-机场-A');
        h.assert(!groups.get('默认代理').proxies.includes('高倍率节点-机场-A-自动选择'));
      }),
    );

    h.test('关闭基础组后，默认代理仍可选地区和低倍率组，各组只测速匹配的节点', () => {
      const cfg = fx.minimalSubscription();
      cfg.proxies = [cfg.proxies[0], { ...cfg.proxies[1], name: '日本 0.3x' }];
      const out = withOptions(api, { 手动选择: false, 自动选择: false }, () => api.main(cfg));
      const groups = new Map(out['proxy-groups'].map((group) => [group.name, group]));
      h.assertDeep(groups.get('默认代理').proxies, ['香港', '日本', '低倍率节点']);
      h.assertDeep(groups.get('香港').proxies, ['🇭🇰 香港 A']);
      h.assertDeep(groups.get('日本').proxies, ['🇯🇵 日本 0.3x']);
      h.assertDeep(groups.get('低倍率节点').proxies, ['🇯🇵 日本 0.3x']);
    });

    h.test('地区和低倍率组直接每 60 秒测速，分流菜单仍引用原组名', () => {
      const out = buildWithAllRegions();
      const groups = new Map(out['proxy-groups'].map((g) => [g.name, g]));
      const proxyNames = new Set(out.proxies.map((p) => p.name));
      for (const name of [...meta.regions, '低倍率节点']) {
        const group = groups.get(name);
        h.assert(group, `应生成${name}组`);
        h.assertEqual(group.type, 'url-test', name);
        h.assertEqual(group.interval, 60, name);
        h.assertEqual(group.lazy, false, name);
        h.assertEqual(group.hidden, false, name);
        h.assert(group.proxies.length > 0 && group.proxies.every((p) => proxyNames.has(p)), `${name} 应只包含节点`);
        h.assert(!groups.has(`${name}-自动选择`), `${name} 不应重复生成自动选择子组`);
        for (const parent of ['默认代理', 'AI', '漏网之鱼', 'GLOBAL']) {
          h.assert(groups.get(parent).proxies.includes(name), `${parent} 应包含${name}`);
        }
      }
      for (const parent of ['默认代理', 'AI', '漏网之鱼']) {
        h.assert(!groups.get(parent).proxies.some((name) => name.endsWith('-自动选择')), parent);
      }
      h.assertEqual(groups.get('其他节点').type, 'select');
      h.assertEqual(groups.get('自动选择').interval, 600);
    });
  }
}

module.exports = { runProbingTests };
