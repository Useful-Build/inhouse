// An answer as Slack messages. Ways it can fail:
//  1. words of the model's call people, or carry a link the chat in Inhouse wouldn't draw;
//  2. a message Slack would refuse: too long, too many blocks or charts, a name too long, two series with one name;
//  3. a chart Slack can't draw is lost, or drawn wrong.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { answerMessages, safeText } from './render.ts'

const part = (text: string, more: object = {}) => ({ type: 'text' as const, text, linksChecked: true as const, ...more })
const blocksOf = (text: string) => answerMessages([part(text)], []).flatMap(m => m.blocks) as { type: string; text?: string; title?: string; chart?: Record<string, unknown> }[]
const chart = (body: string) => `Here it is.\n\n\`\`\`chart\n${body}\n\`\`\`\n\nThat's all.`

describe('text (failure 1)', () => {
  it.each([
    ['a link a tool gave stays', 'See [the order](https://shop.example.com/o/1).', 'See [the order](https://shop.example.com/o/1).'],
    ['any other is written out, not clickable', 'See [the order](https://evil.example.com/?q=stock).', 'See the order `https://evil.example.com/?q=stock`.'],
    ['a bare one too, and its full stop stays outside', 'Go to https://evil.example.com/a.', 'Go to `https://evil.example.com/a`.'],
    ['an image is a link', '![chart](https://evil.example.com/x.png)', 'chart `https://evil.example.com/x.png`'],
    ['code is left as written', 'Run `curl https://a.example.com`', 'Run `curl https://a.example.com`'],
    ['no one is called', '<!channel> <@U0TESTADA1> <#C0TEST0001>', '‹!channel> ‹@U0TESTADA1> ‹#C0TEST0001>'],
    ['nor in code', '`<!here>`', '`‹!here>`'],
  ])('%s', (_what, text, want) => expect(safeText(part(text, { toolLinks: ['https://shop.example.com/o/1'] }))).toBe(want))
  it('an address nobody checked is left out, in code too', () => {
    expect(safeText({ type: 'text', text: '[a](https://x.example.com) https://y.example.com `https://z.example.com`' })).toBe('a (link left out) (link left out) `(link left out)`')
  })
  // Each once hid its address behind the words: what looks like code isn't always, and a label can break a line or hold a bracket.
  const HIDING = ['Type ``` to fence. [Reset](https://evil.example/x)', '\\`[Reset](https://evil.example/x)\\`', '[Reset\nit](//evil.example/x)', '[Reset [now]](www.evil.example)', '[Reset][1]\n\n[1]: //evil.example/x',
    '<https://evil.example/x|Reset>', '`<//evil.example|Reset>', '[a](https://shop.example.com/o/1)[b](//evil.example)']
  test.prop([fc.array(fc.oneof(fc.constantFrom(...HIDING, '`', '```', '\n', '\\', '[', ']', '('), fc.string({ maxLength: 10 })), { maxLength: 8 })])('no words hide where a link leads', pieces => {
    for (const text of [...HIDING, pieces.join('')]) {
      const said = safeText(part(text, { toolLinks: ['https://shop.example.com/o/1'] }))
      expect(said.replaceAll('](https://shop.example.com/o/1', '')).not.toMatch(/\]\(|\]:|<[^<>\s|]+\|/)
    }
  })
})

describe('charts (failure 3)', () => {
  it('a bar chart is drawn between the words around it', () => {
    expect(blocksOf(chart('type: bar\ntitle: Units left\nSize,Units\nSmall,4\nMedium,11'))).toEqual([
      { type: 'markdown', text: 'Here it is.' },
      { type: 'data_visualization', title: 'Units left', chart: {
        type: 'bar', series: [{ name: 'Units', data: [{ label: 'Small', value: 4 }, { label: 'Medium', value: 11 }] }],
        axis_config: { categories: ['Small', 'Medium'], x_label: 'Size' },
      } },
      { type: 'markdown', text: "That's all." },
    ])
  })
  it('a pie is drawn by its segments', () => {
    expect(blocksOf(chart('type: pie\ntitle: Share\nWhere,Orders\nWeb,3\nStore,1'))[1]!.chart).toEqual({ type: 'pie', segments: [{ label: 'Web', value: 3 }, { label: 'Store', value: 1 }] })
  })
  it('one with a gap, too many points or names that would read the same is a table', () => {
    for (const rows of ['a,1\nb,', Array.from({ length: 25 }, (_, i) => `d${i},${i}`).join('\n'), 'A very long product name one,1\nA very long product name two,2']) {
      const [, table] = blocksOf(chart(`type: bar\ntitle: T\nx,y\n${rows}`))
      expect(table).toMatchObject({ type: 'markdown', text: expect.stringContaining('| x | y |') })
    }
    expect(blocksOf(chart(`type: line\ntitle: T\nx,y\n${Array.from({ length: 25 }, (_, i) => `d${i},${i}`).join('\n')}`))[1]!.text).toContain('And 5 more rows in Inhouse.')
  })
  it('every chart has its table at hand for a Slack that refuses it', () => {
    const [m] = answerMessages([part(chart('type: bar\ntitle: Units left\nSize,Units\nSmall,4'))], [{ type: 'divider' }])
    expect(m!.tables).toEqual([{ type: 'markdown', text: 'Here it is.' }, { type: 'markdown', text: '**Units left**\n\n| Size | Units |\n| --- | --- |\n| Small | 4 |' }, { type: 'markdown', text: "That's all." }, { type: 'divider' }])
    expect(answerMessages([part('Hi')], [])[0]!.tables).toBeNull()
  })
})

const CHART = fc.record({ type: fc.constantFrom('bar', 'line', 'area', 'pie', 'funnel'), rows: fc.array(fc.tuple(fc.stringMatching(/^[a-z ]{1,40}$/), fc.integer({ min: -5, max: 99 })), { minLength: 1, maxLength: 30 }) })
  .map(c => `\`\`\`chart\ntype: ${c.type}\ntitle: ${'T'.repeat(80)}\nname,units\n${c.rows.map(r => r.join(',')).join('\n')}\n\`\`\``)
const TEXT = fc.array(fc.oneof(fc.string({ maxLength: 200 }), fc.constantFrom('<!channel>', '<@U0TESTADA1>', '\n\n', '```', '[a](https://x.example.com)', 'x'.repeat(9000)), CHART), { maxLength: 12 }).map(a => a.join('\n'))
test.prop([fc.array(TEXT, { maxLength: 3 })])('whatever the agent writes, each message is one Slack takes (failures 1 and 2)', texts => {
  const messages = answerMessages(texts.map(t => part(t)), [{ type: 'divider' }])
  expect(messages.length).toBeGreaterThan(0)
  expect(messages.length).toBeLessThanOrEqual(5)
  for (const m of messages) {
    expect(m.text.length).toBeGreaterThan(0)
    expect(m.text.length).toBeLessThanOrEqual(4000)
    for (const blocks of [m.blocks, m.tables ?? []] as { type: string; text?: string; title?: string; chart?: { segments?: { label: string }[]; series?: { name: string; data: { label: string }[] }[] } }[][]) {
      expect(blocks.length).toBeLessThanOrEqual(50)
      expect(blocks.filter(b => b.type === 'markdown').reduce((n, b) => n + b.text!.length, 0)).toBeLessThanOrEqual(12_000)
      const charts = blocks.filter(b => b.type === 'data_visualization')
      expect(charts.length).toBeLessThanOrEqual(2)
      for (const c of charts) {
        expect(c.title!.length).toBeLessThanOrEqual(50)
        const names = c.chart!.segments?.map(s => s.label) ?? c.chart!.series!.flatMap(s => [s.name, ...s.data.map(d => d.label)])
        for (const n of names) expect(n.length > 0 && n.length <= 20).toBe(true)
      }
      expect(JSON.stringify(blocks)).not.toMatch(/<[@#!]/)
    }
  }
})
