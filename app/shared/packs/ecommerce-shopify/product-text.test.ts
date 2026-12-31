// Failure modes: code hides in a tag, an attribute, an address or an unclosed element; ordinary formatting is refused;
// a kept script's body is swapped; an invisible character turns the text around.
import { describe, expect, it } from 'vitest'
import { newHiddenCharacter, newMarkup, sameHtml, sameTags } from './product-text.ts'

describe('newMarkup', () => {
  it.each([
    '<p>5 < 6 & <strong class="x">bold</strong></p>',
    '<h2>Size</h2><ul><li>One</li></ul><br/><a href="https://shop.example/a?b=1&amp;c=2" target="_blank">more</a>',
    "<img src='/files/a.jpg' alt='A lamp' width='200'><a href=\"mailto:hi@shop.example\">write</a>",
    '<table><tbody><tr><td colspan="2">x</td></tr></tbody></table>',
  ])('ordinary formatting may be added: %s', to => expect(newMarkup('', to)).toBeNull())

  it.each([
    '<script>x()</script>', '<SCRIPT src=//evil.example>', '<iframe src="https://a.example"></iframe>', '<img src="/a" onerror="x()">',
    '<img src=x onerror=x()>', '<a href="javascript:x()">a</a>', '<a href="java&#115;cript:x()">a</a>', '<a href="&#106;avascript:x()">a</a>',
    '<p style="position:fixed">a</p>', '<svg onload=x()>', '<form action="/x">', '<!-- hidden -->', '<p', '<style>p{}</style>', '<p/onclick=x()>',
    '<a href=" javascript:x()">a</a>', '<a title="a>b" onclick="x()">a</a>', '<meta http-equiv="refresh">', '<img src="//evil.example/a.png">'.replace('src="//', 'src="data:'),
  ])('new code is found: %s', to => expect(newMarkup('<p>old</p>', to)).not.toBeNull())

  it('what was there may stay, word for word only', () => {
    const had = '<div style="color:red">a</div><script>size()</script><iframe src="https://video.example/1"></iframe>'
    expect(newMarkup(had, `<p>new</p>${had}`)).toBeNull()
    expect(newMarkup(had, had.replace('size()', 'steal()'))).toBe('<script>steal()</script>')
    expect(newMarkup(had, had.replace('video.example', 'evil.example'))).toContain('evil.example')
    expect(newMarkup('<b title="x>y">', '<b title="x>" onclick="z()">')).not.toBeNull()
  })
})

it('hidden characters: new ones are found, joined emoji and line breaks are not', () => {
  expect(newHiddenCharacter('', 'a\u202eb', true)).toBe(true)
  expect(newHiddenCharacter('a\u200b', 'a\u200b c', false)).toBe(false)
  expect(newHiddenCharacter('', '👩\u200d🚀', false)).toBe(false)
  expect([newHiddenCharacter('', 'a\nb', true), newHiddenCharacter('', 'a\nb', false)]).toEqual([false, true])
})

it('compares as Shopify stores them', () => {
  expect(sameHtml('<p>a</p>\n<p>b</p>', '<p>a</p> <p>b</p>')).toBe(true)
  expect([sameTags(['b', 'A'], ['a', 'B']), sameTags(['a'], ['a', 'b'])]).toEqual([true, false])
})
