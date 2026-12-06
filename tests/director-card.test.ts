import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyModularConfigToPreset,
  BARD_BASE_PROMPTS,
  buildDirectorBasePreset,
  buildModularPreset,
  DIRECTOR_BASE_PROMPTS,
  MODULAR_BLOCK_IDS,
  parseModularConfig,
} from '../src/core/modular-preset';
import { stamp, type Character } from '../src/core/models';
import {
  buildPromptC0Expander,
  buildPromptC1Architect,
  buildPromptC2Bundle,
  buildPromptC3Fsm,
  buildPromptC4Style,
} from '../src/core/workshop-v2/prompts';
import type { CompiledWorkshopV2Package } from '../src/core/workshop-v2/types';
import { validateCompiledAssets } from '../src/core/workshop-v2/validator';
import { Repository } from '../src/data/repository';
import { exportCard, parseCard } from '../src/services/character-card';
import { loadLibrary } from '../src/services/preset';
import { readSessionCore, saveSessionCore } from '../src/services/psychology/core-adapter';
import { prepareContext } from '../src/services/request-context';
import { importCompiledWorkshopV2Package } from '../src/services/workshop';
import { Workspace } from '../src/services/workspace';

function createRepo(tag: string) {
  const repo = new Repository(`director-card-${tag}-${crypto.randomUUID()}`);
  return { repo, workspace: new Workspace(repo) };
}

test('character card export/parse round-trip preserves cardRole="director"', () => {
  const sample: Character = {
    ...stamp('character'),
    kind: 'character',
    name: '塞巴斯蒂安 × 罗莎',
    description: '# L1\n塞巴斯蒂安与罗莎的鹈鹕镇故事。',
    personality: '冷峻技术流男主与隐忍内向女主。',
    scenario: '鹈鹕镇老农场与山路地下室。',
    firstMessage: '雨点敲在木匠店客厅的窗玻璃上，塞巴斯蒂安停在楼梯口。',
    exampleDialogue: '',
    creatorNotes: '',
    tags: ['导演卡', '双主角'],
    cardRole: 'director',
  };

  const exported = exportCard(sample);
  const parsed = parseCard(exported);
  assert.equal(parsed.cardRole, 'director');
  assert.equal(parsed.name, sample.name);
});

test('modular preset supports Director base mode and cleanly swaps between roleplay and director', () => {
  const directorPreset = buildDirectorBasePreset('测试导演底座');
  assert.equal(directorPreset.modularConfig?.narrativeMode, 'director');

  const parsedCfg = parseModularConfig(directorPreset.modularConfig);
  assert.equal(parsedCfg?.narrativeMode, 'director');

  const base01 = directorPreset.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base01);
  const base02 = directorPreset.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base02);
  const base03 = directorPreset.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base03);
  const depth0 = directorPreset.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.depth0Cue);
  assert.ok(base01 && base02 && base03 && depth0);
  assert.equal(base01.content, DIRECTOR_BASE_PROMPTS.director01.content);
  assert.equal(base02.content, DIRECTOR_BASE_PROMPTS.director02.content);
  assert.equal(base03.content, DIRECTOR_BASE_PROMPTS.director03.content);
  assert.ok(depth0.content.includes('场外导演'));
  assert.ok(base01.content.includes('场外导演'));
  assert.ok(!base01.content.includes('严禁替 {{user}} 说话'));

  // Switching an existing RP preset to Director mode swaps base blocks even when preserveBaseEdits=true
  const rpPreset = buildModularPreset({ narrativeMode: 'roleplay' }, '原RP预设');
  assert.equal(rpPreset.modularConfig?.narrativeMode, 'roleplay');
  const switchedToDirector = applyModularConfigToPreset(
    rpPreset,
    { ...rpPreset.modularConfig!, narrativeMode: 'director' },
    { preserveBaseEdits: true },
  );
  assert.equal(switchedToDirector.modularConfig?.narrativeMode, 'director');
  assert.equal(
    switchedToDirector.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base01)?.content,
    DIRECTOR_BASE_PROMPTS.director01.content,
  );

  // Switching back to RP restores RP base blocks
  const switchedBack = applyModularConfigToPreset(
    switchedToDirector,
    { ...switchedToDirector.modularConfig!, narrativeMode: 'roleplay' },
    { preserveBaseEdits: true },
  );
  assert.equal(switchedBack.modularConfig?.narrativeMode, 'roleplay');
  assert.notEqual(
    switchedBack.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base01)?.content,
    DIRECTOR_BASE_PROMPTS.director01.content,
  );
});

test('Workshop V2 prompts inject Director Mode addenda only when narrativeMode="director"', () => {
  const rpC0 = buildPromptC0Expander({ rawSeedText: '测试草稿', expansionDepth: 'faithful', narrativeMode: 'roleplay' });
  const dirC0 = buildPromptC0Expander({ rawSeedText: '测试草稿', expansionDepth: 'faithful', narrativeMode: 'director' });
  assert.ok(!rpC0.system.includes('Director Mode Addendum'));
  assert.ok(dirC0.system.includes('Director Mode Addendum'));
  assert.ok(dirC0.user.includes('导演卡'));

  const rpC1 = buildPromptC1Architect('双主角草稿', 'standard', 'roleplay');
  const dirC1 = buildPromptC1Architect('双主角草稿', 'standard', 'director');
  assert.ok(!rpC1.system.includes('Director Mode Addendum'));
  assert.ok(dirC1.system.includes('导演卡（Director Card）'));

  const rpC2 = buildPromptC2Bundle('# 蓝图', undefined, 'standard', 'roleplay');
  const dirC2 = buildPromptC2Bundle('# 蓝图', undefined, 'standard', 'director');
  assert.ok(!rpC2.system.includes('Director Mode Addendum'));
  assert.ok(dirC2.system.includes('[导演指令]'));

  const rpC3 = buildPromptC3Fsm('# 蓝图', 'standard', 'roleplay');
  const dirC3 = buildPromptC3Fsm('# 蓝图', 'standard', 'director');
  assert.ok(!rpC3.system.includes('Director Mode Addendum'));
  assert.ok(dirC3.system.includes('双主角耦合建模'));

  const rpC4 = buildPromptC4Style('# 蓝图', 'standard', 'roleplay');
  const dirC4 = buildPromptC4Style('# 蓝图', 'standard', 'director');
  assert.ok(!rpC4.system.includes('Director Mode Addendum'));
  assert.ok(rpC4.system.includes('1000~1600 字'));
  assert.ok(dirC4.system.includes('角色间信息隔离'));
  assert.ok(dirC4.system.includes('1500~2500 字'));
  assert.ok(DIRECTOR_BASE_PROMPTS.director03.content.includes('1500~2500'));
  assert.ok(BARD_BASE_PROMPTS.bard02.content.includes('1500~2800'));
});

test('importCompiledWorkshopV2Package with narrativeMode="director" wires Director Card, Director Preset, default-on Arc, targetName, and auto-mounted conditionalOverlays', async () => {
  const { repo, workspace } = createRepo('e2e-import');
  try {
    const pkg: CompiledWorkshopV2Package = {
      blueprint: '# 1. ArchetypeProfile\ngenre: 现代情感\nrating: MATURE_INTIMATE\nenableIntimacyModule: true\nenableDarkOrCrisisArc: true\nsupportsAgeProgression: false\nprimaryOverlayTypes: [overlay_duel_tension]',
      archetypeSummary: {
        genre: '现代情感',
        rating: 'MATURE_INTIMATE',
        enableIntimacyModule: true,
        enableDarkOrCrisisArc: true,
        supportsAgeProgression: false,
        primaryOverlayTypes: ['overlay_duel_tension'],
      },
      bundle: {
        characterId: 'sebastian_rosa_director',
        name: '塞巴斯蒂安 × 罗莎',
        tags: ['星露谷', '导演卡'],
        profile: '# L1 · 核心身份与外貌\n塞巴斯蒂安（26岁，程序员）与罗莎（25岁，前会计、农场主）。\n\n# L2 · 心理因果与独立性\n两人从匿名聊天室延伸到鹈鹕镇线下博弈。',
        initialScene: {
          time: '春末雨夜 21:30',
          location: '鹈鹕镇老农场木屋',
          environment: '雨水敲打木屋屋檐，煤油灯昏黄。',
          charState: '塞巴斯蒂安靠在门框边，指节摩挲打火机。',
          userState: '罗莎坐在旧桌旁，指尖攥紧茶杯。',
          keyObjects: ['旧笔记本电脑', '温热红茶'],
        },
        firstMessage: '[春末 · 21:30 · 鹈鹕镇老农场木屋]\n雨点砸在刚修补好的屋顶上。塞巴斯蒂安把沾着潮气的外套搭在椅背上，目光落在桌边正低头整理单据的罗莎身上。',
        dynamicExamples: [
          {
            id: 'ex_base',
            tag: 'baseline',
            context: '日常试探',
            user: '[导演指令] 推进两人在木屋里的日常对话，保持表面情侣的克制。',
            char: '塞巴斯蒂安放下工具箱，扫了一眼罗莎刚泡好的茶。',
          },
          {
            id: 'ex_esc',
            tag: 'escalated',
            context: '嫉妒升温',
            user: '[导演指令] 谢恩来送牛奶被塞巴斯蒂安撞见，气氛骤冷。',
            char: '塞巴斯蒂安停在篱笆外，视线在两人之间短暂停留。',
          },
          {
            id: 'ex_climax',
            tag: 'climax',
            context: '地下室摊牌',
            user: '[导演指令] 罗莎推开地下室的门，两人把误会彻底挑明。',
            char: '屏幕冷光照亮塞巴斯蒂安微滞的侧脸，他缓缓起身走向门口。',
          },
        ],
        loreFacts: [
          {
            id: 'lore_farm',
            title: '老农场木屋与地下室',
            group: '地点',
            priority: 10,
            keywords: ['老农场', '木屋', '山路1号', '地下室', '木匠店', '罗宾', '修缮', '鹈鹕镇'],
            semanticSummary: '罗莎继承的老农场与塞巴斯蒂安居住的木匠店地下室',
            content: '罗莎从祖祖城回到鹈鹕镇继承爷爷的老农场，并请木匠罗宾修缮木屋；塞巴斯蒂安住在山路1号木匠店的地下室。',
          },
        ],
      },
      fsm: {
        schemaVersion: '3.1',
        characterId: 'sebastian_rosa_director',
        archetype: {
          genre: '现代情感',
          rating: 'MATURE_INTIMATE',
          enableIntimacyModule: true,
          enableDarkOrCrisisArc: true,
          supportsAgeProgression: false,
          primaryOverlayTypes: ['overlay_duel_tension'],
        },
        mode: 'immersive',
        maxActiveDirectives: 4,
        staticProfile: {
          coreDrive: '塞巴斯蒂安渴望彻底掌控与独占；罗莎通过信任中的顺从卸下焦虑。',
          psychologicalAnchor: '木屋雨夜与匿名聊天室的共同秘密。',
          hardLimits: '严格服从场外导演调度，并维持角色之间真实的信息隔离。',
          interactionStyle: '第三人称双视角拉扯，日常克制与夜间高张力反差。',
        },
        numericFields: [
          {
            key: 'jealousy',
            label: '占有嫉妒值',
            min: 0,
            max: 100,
            initial: 30,
            maxDelta: { up: 30, down: 20 },
            policy: 'auto',
            note: '衡量塞巴斯蒂安因谢恩等外界变数产生的占有欲与失控倾向。',
          },
        ],
        intimacyFields: null,
        flags: [
          {
            key: 'truth_revealed',
            label: '真实心意摊牌',
            initial: false,
            policy: 'review',
            triggerHint: '两人在地下室挑明拒绝谢恩并确立真情侣关系时置为 true。',
          },
        ],
        bondTagProgression: {
          initialTag: '表面情侣',
          cooldownTurns: 2,
          tiers: [
            { stage: 1, tag: '表面情侣' },
            { stage: 2, tag: '暗流涌动' },
            { stage: 3, tag: '真正确立' },
          ],
        },
        stressRules: [
          {
            id: 'rule_jealous_duel',
            name: '醋意逼近对峙态',
            priority: 10,
            styleOverlayId: 'overlay_duel_tension',
            enterAll: [{ kind: 'field', field: 'jealousy', op: '>=', value: 70 }],
            exitAny: [{ kind: 'field', field: 'jealousy', op: '<=', value: 50 }],
            directive: '塞巴斯蒂安的语调骤降，克制地逼近罗莎试探她与谢恩的真实边界；罗莎在察觉压迫感时呼吸微紧但仍保留自身判断。',
          },
        ],
      },
      style: {
        stylePackId: 'pack_seb_rosa_director',
        stylePackName: '星露谷雨夜导演风格包',
        baseStyle: {
          soulAndPriority: '第三人称全剧情导演视角，AI 同时演绎塞巴斯蒂安、罗莎与镇民配角。',
          craftAndSpectrum: '双主角声线清晰区分：塞巴斯蒂安冷淡简短，罗莎细腻克制。',
          pacingRules: '常规戏流畅推进，高张力冲突交由条件覆层精准接管。',
        },
        conditionalOverlays: {
          overlay_duel_tension: {
            triggerCondition: '当醋意逼近对峙态激活时',
            content: '【DIRECTOR_DUEL_OVERLAY】放大双主角之间的空间压迫、目光回避与微动作细节。单轮充分展开 2~4 个递进动作/交互切片，将正文铺陈至 1500~2500 字的饱满张力后，以动作余波、呼吸停顿或环境声响自然落幕，不草草收尾，也严禁无限拉长导致截断。',
          },
        },
        depth0Cue: '第三人称全员演出，将用户输入视为场外导演指令或续写信号，首行附 [日期 · 时间 · 地点]。',
      },
      errors: [],
      repairAttempts: { bundle: 0, fsm: 0, style: 0 },
      sourceRoute: 'c1',
      compileIntensity: 'standard',
      narrativeMode: 'director',
    };

    assert.deepEqual(validateCompiledAssets(pkg.bundle, pkg.fsm, pkg.style, 'standard'), []);

    const imported = await importCompiledWorkshopV2Package(workspace, repo, pkg, {
      createMainSession: true,
      overlayPreset: true,
      saveToLibrary: true,
    });

    // 1. Character is a Director Card with bound Director Preset & WorldBook
    assert.equal(imported.character.cardRole, 'director');
    assert.ok(imported.character.presetId);
    assert.ok(imported.worldBook);
    assert.ok(imported.mainSession);
    assert.equal(imported.mainSession.title, '塞巴斯蒂安 × 罗莎 · 故事主线');
    assert.equal(imported.mainSession.arc?.enabled, true);

    // 2. Bound preset uses Director base (modularConfig.narrativeMode === 'director')
    const library = await loadLibrary(repo);
    const boundPresetItem = library.items.find(i => i.id === imported.character.presetId);
    assert.ok(boundPresetItem);
    assert.equal(boundPresetItem.preset.modularConfig?.narrativeMode, 'director');
    assert.ok(boundPresetItem.preset.name.includes('导演专属预设'));

    // 3. Psychology Core defaults unbound targetName to '另一主角' (not 'User')
    const records = await repo.list();
    const { config: coreCfg, state: coreState } = readSessionCore(imported.mainSession, records);
    assert.ok(coreCfg && coreState);
    assert.equal(coreCfg.targetName, '另一主角');

    // 4. Runtime prepareContext injects Director Base prompt, keeps overlay off while idle,
    //    and auto-mounts overlay_duel_tension when jealousy crosses >= 70!
    const turns = [{ role: 'user' as const, text: '[导演指令] 推进两人在木屋门口撞见谢恩后的对峙。' }];
    const idleCtx = await prepareContext(repo, imported.character, imported.mainSession, boundPresetItem.preset, records, turns);
    const idleAllText = [idleCtx.system, ...idleCtx.turns.map(t => t.text)].join('\n');
    assert.ok(idleAllText.includes('场外导演'), 'Director base prompt must be present in context');
    assert.ok(!idleAllText.includes('DIRECTOR_DUEL_OVERLAY'), 'Conditional overlay must stay off while rule is inactive');

    const highJealousyState = {
      ...coreState,
      values: { ...coreState.values, jealousy: 85 },
    };
    const activeSession = await saveSessionCore(repo, imported.mainSession.id, coreCfg, highJealousyState);
    const activeRecords = await repo.list();
    const activeCtx = await prepareContext(repo, imported.character, activeSession, boundPresetItem.preset, activeRecords, turns);
    const activeAllText = [activeCtx.system, ...activeCtx.turns.map(t => t.text)].join('\n');
    assert.ok(activeAllText.includes('DIRECTOR_DUEL_OVERLAY'), 'Conditional overlay must auto-mount on Director Card when stress rule triggers');
    assert.ok(
      activeCtx.report.some(line => line.includes('条件覆层自动挂载') && line.includes('overlay_duel_tension')),
      'Preview report should list auto-mounted Director overlay',
    );
  } finally {
    repo.close();
  }
});
