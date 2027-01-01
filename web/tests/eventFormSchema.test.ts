import { describe, expect, it } from 'vitest';
import {
  EVENT_FORM_MAX_BLOCKS,
  buildSubmissionAnswerItems,
  createBeatmapReviewTemplate,
  createBlock,
  createEmptyFormSchema,
  createSignupFormTemplate,
  deriveFormSubmissionTitle,
  exportSubmissionsToCsv,
  isDuplicateLegacyNoticeBlock,
  legacyConfigToFormSchema,
  stripDuplicateLegacyNotice,
  validateAndNormalizeFormAnswers,
  validateAndNormalizeFormSchema,
  type EventFormSchema,
} from '../src/lib/eventFormSchema';

describe('eventFormSchema', () => {
  it('losslessly converts legacy review config to generic blocks', () => {
    const schema = legacyConfigToFormSchema({
      description: '旧规则说明',
      qqGroup: '876806164',
      qqGroupNote: '请填写群内账号',
      requireQq: true,
      deadlineAt: 1798761540000,
      maxPerUser: 2,
    });
    expect(schema.enableReview).toBe(true);
    expect(schema.hasDeadline).toBe(true);
    expect(schema.hasLimit).toBe(true);
    expect(schema.blocks.some((b) => b.type === 'text_notice')).toBe(false);
    expect(schema.blocks.some((b) => b.type === 'info_card' && b.content === '876806164' && b.copyable)).toBe(true);
    expect(schema.blocks.some((b) => b.type === 'beatmap' && b.allowLink && b.allowOsz)).toBe(true);
    expect(schema.blocks.some((b) => b.type === 'checkbox_confirm' && b.required)).toBe(true);
    expect(schema.blocks.some((b) => b.type === 'short_text' && b.required)).toBe(true);
    expect(schema.blocks.some((b) => b.type === 'long_text' && !b.required)).toBe(true);
  });

  const legacyNotice = { ...createBlock('text_notice', 'legacy_notice'), title: '活动说明', description: ' 旧规则说明 ' };
  const customNotice = { ...legacyNotice, id: 'custom_notice' };

  it('strips only the matching legacy notice after trimming both descriptions', () => {
    const schema = { ...createEmptyFormSchema(), blocks: [legacyNotice, customNotice] };
    const description = '\n旧规则说明\t';
    expect(isDuplicateLegacyNoticeBlock(legacyNotice, description)).toBe(true);
    expect(isDuplicateLegacyNoticeBlock(customNotice, description)).toBe(false);
    const result = stripDuplicateLegacyNotice(schema, description);
    expect(result).not.toBe(schema);
    expect(result.blocks).toEqual([customNotice]);
    expect(schema.blocks).toEqual([legacyNotice, customNotice]);
  });

  it.each(['截止前请备份谱面', '', '  '])('preserves a legacy notice with edited title %j', title => {
    const notice = { ...legacyNotice, title };
    const schema = { ...createEmptyFormSchema(), blocks: [notice] };
    expect.soft(isDuplicateLegacyNoticeBlock(notice, '旧规则说明')).toBe(false);
    expect(stripDuplicateLegacyNotice(schema, '旧规则说明')).toBe(schema);
    expect(schema.blocks[0]).toBe(notice);
  });

  it.each(['', '  ', null, undefined, '其他规则'])('keeps the original schema for description %j', description => {
    const schema = { ...createEmptyFormSchema(), blocks: [legacyNotice] };
    expect(isDuplicateLegacyNoticeBlock(legacyNotice, description)).toBe(false);
    expect(stripDuplicateLegacyNotice(schema, description)).toBe(schema);
  });

  it('keeps blank notices, user notices and other block types even when the text matches', () => {
    const blank = { ...legacyNotice, description: ' ' };
    expect(isDuplicateLegacyNoticeBlock(blank, '')).toBe(false);
    const card = { ...createBlock('info_card', 'legacy_notice'), description: '旧规则说明' };
    const schema = { ...createEmptyFormSchema(), blocks: [customNotice, card] };
    expect(stripDuplicateLegacyNotice(schema, '旧规则说明')).toBe(schema);
  });

  it('validates schema constraints and rejects invalid configurations', () => {
    expect(() =>
      validateAndNormalizeFormSchema({
        version: 1,
        enableReview: false,
        hasDeadline: false,
        hasLimit: false,
        blocks: Array.from({ length: EVENT_FORM_MAX_BLOCKS + 1 }, (_, i) => createBlock('short_text', `b${i}`)),
      }),
    ).toThrow(/最多支持添加/);

    expect(() =>
      validateAndNormalizeFormSchema({
        version: 1,
        enableReview: false,
        hasDeadline: false,
        hasLimit: false,
        blocks: [createBlock('short_text', 'dup'), createBlock('long_text', 'dup')],
      }),
    ).toThrow(/重复/);

    expect(() =>
      validateAndNormalizeFormSchema({
        version: 1,
        enableReview: true,
        hasDeadline: false,
        hasLimit: false,
        blocks: [{ ...createBlock('beatmap', 'bm'), allowLink: false, allowOsz: false }],
      }),
    ).toThrow(/至少需要允许一种/);

    expect(() =>
      validateAndNormalizeFormSchema({
        version: 1,
        enableReview: false,
        hasDeadline: false,
        hasLimit: false,
        blocks: [{ ...createBlock('single_choice', 'sc'), options: ['   ', ''] }],
      }),
    ).toThrow(/至少需要保留一个有效选项/);

    const tpl = createBeatmapReviewTemplate();
    expect(validateAndNormalizeFormSchema(tpl).blocks.length).toBe(tpl.blocks.length);
  });

  it('validates and normalizes form answers including required, choice, and checkbox rules', () => {
    const schema = createSignupFormTemplate();
    const confirm = createBlock('checkbox_confirm', 'agree');
    const multi = createBlock('multi_choice', 'tags');
    if (multi.type === 'multi_choice') {
      multi.options = ['Std', 'Taiko', 'Catch'];
      multi.required = true;
    }
    schema.blocks.push(confirm, multi);

    expect(() => validateAndNormalizeFormAnswers(schema, {})).toThrow(/请填写/);

    const contactId = schema.blocks[1].id;
    const choiceId = schema.blocks[2].id;
    expect(() =>
      validateAndNormalizeFormAnswers(schema, {
        [contactId]: 'alice',
        [choiceId]: '不存在的选项',
        agree: true,
        tags: ['Std'],
      }),
    ).toThrow(/选项无效/);

    const ok = validateAndNormalizeFormAnswers(schema, {
      [contactId]: '  alice  ',
      [choiceId]: '正式参赛',
      agree: true,
      tags: ['Std', 'Std', 'Taiko'],
    });
    expect(ok).toEqual({
      [contactId]: 'alice',
      [choiceId]: '正式参赛',
      agree: true,
      tags: ['Std', 'Taiko'],
    });
    expect(deriveFormSubmissionTitle(schema, ok, 'fallback')).toBe('fallback 的提交');
    expect(deriveFormSubmissionTitle(schema, ok, 'fallback')).not.toContain('alice');
  });

  it('accepts legacy 4000-character text_notice descriptions', () => {
    const res = validateAndNormalizeFormSchema({
      version: 1,
      enableReview: true,
      hasDeadline: false,
      hasLimit: true,
      blocks: [{ id: 'legacy_notice', type: 'text_notice', title: '活动说明', description: 'a'.repeat(4000) }],
    });
    expect(res.blocks[0].description.length).toBe(4000);
  });

  it('exports CSV with UTF-8 BOM, proper quoting, and formula-injection protection', () => {
    const schema = {
      version: 1 as const,
      enableReview: false,
      hasDeadline: false,
      hasLimit: false,
      blocks: [
        { id: 'nick', type: 'short_text' as const, title: '昵称', description: '', placeholder: '', required: false, maxLength: 50 },
        { id: 'agree', type: 'checkbox_confirm' as const, title: '确认', description: '', checkLabel: 'ok', required: false },
      ],
    };
    const csv = exportSubmissionsToCsv(schema, [
      {
        id: 'sub-1',
        sourceType: 'form',
        title: '=SUM(A1:A2)',
        osuUrl: null,
        qqNumber: '',
        note: 'hello, "world"',
        formAnswers: { nick: '+danger', agree: true },
        status: 'pending',
        createdAt: 1700000000000,
        submitter: { osuId: 42, username: 'tester' },
      },
    ]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain("'+danger");
    expect(csv).toContain('"hello, ""world"""');
    expect(csv).toContain('已确认');
  });

  it('maps legacy qqNumber and note into unified answer items without fabricating confirmation', () => {
    const schema = legacyConfigToFormSchema({ qqGroup: '876806164', requireQq: true });
    const items = buildSubmissionAnswerItems(schema.blocks, {
      formAnswers: null,
      qqNumber: '1208604740',
      note: '还没好',
    });
    expect(items).toEqual([
      { key: 'legacy_qq', label: '群内联系账号（QQ）', value: '1208604740', copyable: true, fullWidth: false },
      { key: 'legacy_note', label: '备注说明', value: '还没好', copyable: false, fullWidth: true },
    ]);
  });

  it('keeps formAnswers order, omits checked required checkbox_confirm, and marks flags accurately', () => {
    const schema = legacyConfigToFormSchema({ qqGroup: '876806164', requireQq: true });
    const items = buildSubmissionAnswerItems(schema.blocks, {
      formAnswers: { legacy_confirm: true, legacy_qq: '2031258169', legacy_note: '测试备注' },
      qqNumber: null,
      note: '',
    });
    expect(items).toEqual([
      { key: 'legacy_qq', label: '群内联系账号（QQ）', value: '2031258169', copyable: true, fullWidth: false },
      { key: 'legacy_note', label: '备注说明', value: '测试备注', copyable: false, fullWidth: true },
    ]);

    const optionalConfirmBlocks: EventFormSchema['blocks'] = [
      { id: 'opt_confirm', type: 'checkbox_confirm', title: '可选确认', description: '', checkLabel: '愿意参与交流', required: false },
    ];
    expect(buildSubmissionAnswerItems(optionalConfirmBlocks, { formAnswers: { opt_confirm: true } })).toEqual([
      { key: 'opt_confirm', label: '可选确认', value: '已确认', copyable: false, fullWidth: false },
    ]);
  });

  it('marks contact-like short_text blocks copyable and skips duplicate legacy fields', () => {
    const blocks: EventFormSchema['blocks'] = [
      { id: 'b_qq', type: 'short_text', title: '你的 QQ 号', description: '', placeholder: '', required: false, maxLength: 32 },
      { id: 'b_contact', type: 'short_text', title: '联系方式', description: '', placeholder: '', required: false, maxLength: 32 },
      { id: 'b_acct', type: 'short_text', title: '群内账号', description: '', placeholder: '', required: false, maxLength: 32 },
      { id: 'b_uid', type: 'short_text', title: 'Game UID', description: '', placeholder: '', required: false, maxLength: 32 },
      { id: 'b_nick', type: 'short_text', title: '昵称', description: '', placeholder: '', required: false, maxLength: 32 },
      { id: 'b_choice', type: 'single_choice', title: 'QQ 群分组', description: '', options: ['A'], required: false },
      { id: 'legacy_note', type: 'long_text', title: '补充说明', description: '', placeholder: '', required: false, maxLength: 500 },
      { id: 'legacy_qq', type: 'short_text', title: '联系 QQ', description: '', placeholder: '', required: false, maxLength: 32 },
    ];
    const items = buildSubmissionAnswerItems(blocks, {
      formAnswers: {
        b_qq: '10001',
        b_contact: 'foo@bar',
        b_acct: 'acct1',
        b_uid: '9988',
        b_nick: 'tester',
        b_choice: 'A',
        legacy_qq: '20002',
        legacy_note: 'new note',
      },
      qqNumber: '30003',
      note: 'old note',
    });
    expect(items.filter((i) => i.copyable).map((i) => i.key)).toEqual(['b_qq', 'b_contact', 'b_acct', 'b_uid', 'legacy_qq']);
    expect(items.filter((i) => i.fullWidth).map((i) => i.key)).toEqual(['legacy_note']);
    expect(items.filter((i) => i.key === 'legacy_qq')).toHaveLength(1);
    expect(items.filter((i) => i.key === 'legacy_note')).toHaveLength(1);
  });

  it('returns empty array when no answers, qqNumber, or note are visible', () => {
    expect(buildSubmissionAnswerItems([], { formAnswers: null, qqNumber: null, note: '' })).toEqual([]);
  });

  it('does not mark unknown historical keys copyable unless key is legacy_qq', () => {
    const items = buildSubmissionAnswerItems([], {
      formAnswers: { qq_group: 'A', contact_mode: 'wechat', legacy_qq: '123456' },
      qqNumber: null,
      note: '',
    });
    expect(items.filter((i) => i.copyable).map((i) => i.key)).toEqual(['legacy_qq']);
  });
});
