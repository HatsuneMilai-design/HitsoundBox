import { describe, expect, it } from 'vitest';
import {
  EVENT_FORM_MAX_BLOCKS,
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
});
