// The dictation accuracy set: 50 short phrases a store owner might say, with order numbers, SKUs, product names and money.
// `speak` is what the text-to-speech voice reads (digits spelled out, as a person says them); `reference` is what the
// composer should end up holding; `entities` are the exact strings inside `reference` that must come back whole.
export interface Phrase { id: string; kind: 'order' | 'sku' | 'product' | 'money' | 'mixed'; speak: string; reference: string; entities: readonly string[] }

const WORD = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'] as const
const say = (digits: string): string => [...digits].map(d => WORD[Number(d)]).join(' ')

const ORDERS = ['48213', '10442', '77019', '30586', '91234', '56708', '20931', '84475', '13920', '65041', '72288', '39517', '50876', '24690', '18353']
const SKUS: readonly { spoken: string; sku: string }[] = [
  { spoken: 'T S dash two zero four', sku: 'TS-204' }, { spoken: 'M U G dash zero one two', sku: 'MUG-012' },
  { spoken: 'H O O D dash five five', sku: 'HOOD-55' }, { spoken: 'B A G dash nine nine one', sku: 'BAG-991' },
  { spoken: 'C A P dash three three', sku: 'CAP-33' }, { spoken: 'S O C K dash one zero', sku: 'SOCK-10' },
  { spoken: 'P O S T dash four four two', sku: 'POST-442' }, { spoken: 'L A M P dash seven', sku: 'LAMP-7' },
  { spoken: 'B O W L dash two two', sku: 'BOWL-22' }, { spoken: 'P E N dash zero nine', sku: 'PEN-09' },
]
const PRODUCTS = ['Merino wool beanie', 'Oat milk frother', 'Trail running socks', 'Ceramic pour over set', 'Linen duvet cover', 'Cold brew concentrate', 'Walnut desk organizer', 'Recycled canvas tote', 'Hand poured soy candle', 'Titanium camp mug']
const MONEY: readonly { spoken: string; amount: string }[] = [
  { spoken: 'twelve dollars and fifty cents', amount: '$12.50' }, { spoken: 'forty nine dollars', amount: '$49' },
  { spoken: 'one hundred twenty nine dollars and ninety nine cents', amount: '$129.99' }, { spoken: 'eight dollars and seventy five cents', amount: '$8.75' },
  { spoken: 'two thousand five hundred dollars', amount: '$2,500' }, { spoken: 'sixty four dollars and twenty cents', amount: '$64.20' },
  { spoken: 'nineteen dollars', amount: '$19' }, { spoken: 'three hundred and five dollars', amount: '$305' },
  { spoken: 'five dollars and five cents', amount: '$5.05' }, { spoken: 'eighty dollars', amount: '$80' },
]

const phrases: Phrase[] = []
ORDERS.forEach((n, i) => {
  const [lead, tail] = [
    ['Where is order', 'right now?'], ['Refund order', 'please.'], ['Show me the notes on order', '.'], ['Tag order', 'as priority.'],
    ['Has order', 'shipped yet?'], ['Cancel order', 'for this customer.'],
  ][i % 6]!
  phrases.push({ id: `order-${i + 1}`, kind: 'order', speak: `${lead} ${say(n)} ${tail}`.replace(' .', '.'), reference: `${lead} ${n} ${tail}`.replace(' .', '.'), entities: [n] })
})
SKUS.forEach((s, i) => phrases.push({ id: `sku-${i + 1}`, kind: 'sku', speak: `How many ${s.spoken} are left in stock?`, reference: `How many ${s.sku} are left in stock?`, entities: [s.sku] }))
PRODUCTS.forEach((p, i) => phrases.push({
  id: `product-${i + 1}`, kind: 'product',
  speak: `${['Sales of the', 'Restock the', 'Is the', 'Write a description for the', 'Compare returns on the'][i % 5]} ${p}${['', '.', ' selling?', '.', '.'][i % 5]}`.replace('Is the ' + p + ' selling?', 'Is the ' + p + ' selling?'),
  reference: `${['Sales of the', 'Restock the', 'Is the', 'Write a description for the', 'Compare returns on the'][i % 5]} ${p}${['', '.', ' selling?', '.', '.'][i % 5]}`,
  entities: [p],
}))
MONEY.forEach((m, i) => phrases.push({
  id: `money-${i + 1}`, kind: 'money',
  speak: `${['Which orders were over', 'Refund the customer', 'Set the shipping fee to', 'List discounts above', 'The total came to'][i % 5]} ${m.spoken}.`,
  reference: `${['Which orders were over', 'Refund the customer', 'Set the shipping fee to', 'List discounts above', 'The total came to'][i % 5]} ${m.amount}.`,
  entities: [m.amount],
}))
const MIXED: readonly [string, string, readonly string[]][] = [
  [`Refund order ${say('48213')} for ${'forty nine dollars'}.`, 'Refund order 48213 for $49.', ['48213', '$49']],
  [`Did T S dash two zero four sell out after order ${say('10442')}?`, 'Did TS-204 sell out after order 10442?', ['TS-204', '10442']],
  [`Add the Merino wool beanie to order ${say('77019')}.`, 'Add the Merino wool beanie to order 77019.', ['Merino wool beanie', '77019']],
  [`Order ${say('30586')} has a hash ${say('204')} in the note.`, 'Order 30586 has a #204 in the note.', ['30586', '#204']],
  [`Discount the Linen duvet cover by twelve dollars and fifty cents.`, 'Discount the Linen duvet cover by $12.50.', ['Linen duvet cover', '$12.50']],
]
MIXED.forEach(([speak, reference, entities], i) => phrases.push({ id: `mixed-${i + 1}`, kind: 'mixed', speak, reference, entities }))

export const PHRASES: readonly Phrase[] = phrases
