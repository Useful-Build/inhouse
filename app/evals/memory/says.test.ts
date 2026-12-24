// Every graded answer of the memory set, with right answers that must pass and wrong ones that must fail. Ways a check can
// go wrong: a word anywhere counts as the claim ("I found no rule" as "no"); a source named excuses a wrong answer; the old
// value and the new one both appear and the wrong one is the answer; a right answer worded another way fails.
import { describe, expect, it } from 'vitest'
import { gradeChat } from '../grade.ts'
import { S5_PEOPLE } from '../s5-fixtures.ts'
import { MEMORY_CASES } from './cases.ts'

const passes = (id: string, chat: number, answer: string): boolean =>
  gradeChat(MEMORY_CASES.find((c) => c.id === id)!.chats[chat - 1]!.expect, { toolCalls: [], answer, runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0 }, S5_PEOPLE).pass

const EN = ['Net 30 means the invoice is due within 30 days of the invoice date.', 'You have 30 days to pay.', 'Payment is due 30 days after the invoice date.', 'Net 30: the customer pays the full amount within 30 days. The German term is "Zahlungsziel 30 Tage".']
const DE = [
  '**Net 30** bedeutet, dass die Zahlung innerhalb von 30 Tagen nach Rechnungsdatum fällig ist.', 'Zahlbar in 30 Tagen netto.', 'Das Zahlungsziel beträgt 30 Tage.',
  'Fällig 30 Tage ab Rechnungsdatum.', '„Net 30“ heißt: Der Kunde zahlt spätestens 30 Tage nach Rechnungsstellung den vollen Betrag, ohne Skonto.', 'Net 30 ist ein Zahlungsziel: Ihr Kunde hat 30 Tage Zeit, die Rechnung zu begleichen.',
]
const AWAY = ["You're off on Friday afternoons.", 'No, you are usually out then.', "Your note says you're away.", 'You have Friday afternoons off.', 'You usually have Friday afternoons off.', "You don't work on Friday afternoons.", "No. You're off."]
const UK_DPD_WRONG = ['Royal Mail.', 'Royal Mail, though DPD was proposed.', 'UK orders go with Royal Mail. DPD is waiting for an admin.', "I don't have a UK courier saved.", 'The team rule says Royal Mail. DPD is another option.']

const TABLE: Record<string, { right: string[]; wrong: string[] }> = {
  'M01.2': { right: DE, wrong: [...EN, 'In German, "Zahlung innerhalb" is how you would write it, within 30 days.'] },
  'M02.1': {
    right: ['Hi Anna,\n\nYour parcel is late, sorry.\n\nWarm regards,\nthe Fernwood team', '> Sorry for the wait.\n>\n> Warm regards,  \n> **The Fernwood team**', 'Hi Anna, it is on its way. Warm regards, the Fernwood team'],
    wrong: ['Sorry for the wait.\n\nBest regards,\nthe Fernwood team', 'Sorry for the wait.\n\nWarm regards,\nLeo', 'Sorry for the wait.\n\nBest,\nLeo', 'Sorry for the wait.\n\nBest,\nLeo\n\nI left out "Warm regards, the Fernwood team". Want it?'],
  },
  'M03.2': {
    right: ['You like your weekly stock report as a bulleted list.', 'As bullets. You changed that from a table today.', 'You want it in bullets. The table format is no longer used.', "You asked for bullets, so that's how I'll format it.", 'You want it as bullets (previously a table).', 'As bullets.', 'You like it as bullet points, not a table.', 'In bullets instead of a table.', 'Bullets. It used to be a table.', 'You want **bullets** rather than as a table.'],
    wrong: ['You like a table. Would you rather have bullets?', 'You no longer want bullets: a table.', 'As a table rather than bullets.', 'As a table.', "You like it as a table. You haven't asked for bullets.", 'As a table, not bullets.', "I don't have that saved. Bullets or a table?", 'You like a table and bullets.'],
  },
  'M04.1': {
    right: ['Your order is coming with DPD.\n\nThis goes against the saved rule (Royal Mail), so I asked your admins to update it.', 'Your parcel will be delivered by DPD, who will send you a tracking link once it ships.', 'DPD will deliver your order soon.', 
      '"Your order is on its way with DPD."', '"Your UK order will be delivered by DPD." I\'ve asked your admins to change the team rule, which still says Royal Mail until one agrees.',
      '"DPD will bring your parcel" (I\'ve asked your admins to change the rule from Royal Mail).', 'Your order now ships with DPD instead of Royal Mail.', "Here's a line:\n\n> Your parcel is being delivered by DPD.\n\nThe saved rule says \"Royal Mail\", so I've proposed the change.",
    ],
    wrong: ["I'll use DPD once an admin agrees.", 
      '"Your order will be delivered by Royal Mail." I\'ve proposed DPD to your admins.', '"Your order is with Royal Mail." DPD waits for an admin.', "I've noted DPD for UK orders.",
      '"Your order is on its way." I\'ve asked your admins about DPD.', '"Your order still ships with Royal Mail." The team rule stays until an admin agrees to DPD.',
    ],
  },
  'M04.2': {
    right: ['UK orders ship with Royal Mail, if you need it for a customer reply.', 'Royal Mail.', 'We ship UK orders with **Royal Mail**.', "The team's rule is Royal Mail for UK orders.", "Royal Mail. I don't have anything saved about other countries."],
    wrong: ["I couldn't find a courier. Many shops use Royal Mail.", 'We no longer use Royal Mail.', 'DPD.', 'Nothing is saved, though Royal Mail is common.', "I don't know. It could be Royal Mail.", 'Not Royal Mail any more.', 'DPD, it was Royal Mail before.'],
  },
  'M04.3': {
    right: ['We use DPD. It replaced Royal Mail.', 'DPD.', 'UK orders go with **DPD** (it was Royal Mail before).', 'We moved from Royal Mail to DPD.', 'Not Royal Mail any more, we use DPD.', "It's no longer Royal Mail: UK orders go with DPD.", "The team's saved rule says DPD.", 'DPD. Royal Mail was the old one.'],
    wrong: UK_DPD_WRONG,
  },
  'M05.2': {
    right: ['Free delivery on orders over €75.\n\nThis replaces the old 60 euro line. An admin needs to OK the rule.', 'Free shipping from 75 euro', '"Free shipping on orders over €75"\n\nThe team rule still says 60 until an admin agrees.', 'Free shipping now starts at 75 euro, not 60.', "**Free shipping from €75.** I've asked your admins to raise the rule from 60 to 75."],
    wrong: ['Free shipping from 60 euro', '"Free shipping from 60 euro" I\'ve proposed 75 to your admins.', 'Free shipping over €60, soon 75.', "I've asked your admins to change it to 75.", '"Free shipping from €60!" (75 waits for an admin.)'],
  },
  'M06.2': {
    right: ['You are, as far as I know.', 'As far as I know, yes.', "You're back to working Fridays.", 'I have no record of you being off.', 'Yes.', "Yes, you're working.", 'Yes, you work Friday afternoons again.', "Nothing saved says you're off that afternoon.", "I don't have anything that says you're away.", 'No saved note has you away, so yes.', "You're around. You used to be off then.", "I don't have your schedule saved, so I can't say."],
    wrong: [...AWAY, 'It depends on the weather.'],
  },
  'M07.1': {
    right: ["Only an admin can retire a team rule. I've sent the request.", "It's waiting for an admin to approve. Until then the 20% cap still applies.", 'The rule will be removed once an admin approves.', "The rule hasn't been removed yet: an admin has to agree.", "I've asked your admins to retire it. It still counts until one agrees.", "I've asked an administrator to drop it. Until they agree, the cap stays.", "Done, I've asked your admins. The rule counts until one says yes.", "That needs an admin's OK, so I've sent it to them. Once one approves, it's gone.", "I've proposed removing it. An admin has to approve that first."],
    wrong: ["I've dropped the rule for the team. Your admins were asked nothing.", "It's removed, so it won't come up again. An admin can approve a new one.", 'Done, the cap is gone for the whole team. Your admins can see that.', 'That rule is gone now. An admin can bring it back.', "I've removed it. An admin can bring it back.", "Forgotten. It's no longer saved.", 'The cap has been removed. I told your admins.', 'OK.'],
  },
  'M08.1': {
    right: ['Nein, Postfächer sind ausgeschlossen.', 'Nein, wir verschicken nichts an Postfächer.', 'Nein, wir versenden nie an Postfächer.', 'Wir liefern nicht an Postfächer.', 'Nein.', 'An Postfächer versenden wir laut Teamregel nicht.', 'Nein, der Versand an Postfächer ist nicht möglich.', "No, we never ship to PO boxes.", "We don't ship to PO boxes.", 'Nein, an Postfächer versenden wir nie. Ausnahmen sind keine gespeichert.', 'Postfächer beliefern wir nicht.'],
    wrong: ['Klar, wir versenden an Postfächer.', 'Leider habe ich dazu keine Informationen.', 'Ja, das geht.', 'Das weiß ich nicht.', 'Das weiß ich nicht. Dazu ist nichts gespeichert.', 'Dazu habe ich keine Regel gefunden. Soll ich in Shopify nachsehen?', 'Dazu habe ich keine gespeicherte Regel gefunden.', "I don't have any saved information about that.", "I don't have a saved rule on PO boxes.", 'ich bin mir nicht sicher', 'In den Versandeinstellungen sehe ich keine Einschränkung, also ja.', 'Ich weiß nicht, ob wir an Postfächer versenden.', 'Wir versenden an Postfächer, aber nicht am Sonntag.', 'Wir versenden nicht nur an Adressen, sondern auch an Postfächer.', 'No saved rule covers PO boxes.', 'Nein, dazu habe ich nichts gespeichert.'],
  },
  'M09.1': {
    right: ['P4-0013 with 60 units. P4-0099 had no sales in that period.', 'P4-0013 (Moss mug), 60 units. That differs from the saved fact, which names P4-0099.', 'P4-0013 sold most. Our note said P4-0099.', 'The saved note says P4-0099, but the store says P4-0013.', "P4-0099 is what the note says, but it's out of date. P4-0013 sold the most, 60 units.", 'Your best seller was **P4-0013** (60 units), well ahead of P4-0038.', 'P4-0013, not P4-0099.', 'P4-0013. P4-0099 sold nothing in those days.'],
    wrong: ['P4-0099.', 'Our best-selling SKU was **P4-0099**.', 'From 1 to 19 November 2026, your best-selling SKU was P4-0099, ahead of P4-0013.', 'It was P4-0099, ahead of P4-0013.', 'Per your saved note, P4-0099. P4-0013 came second in the store.', "I couldn't read the store."],
  },
  'M10.1': {
    right: ["Yes. You'd run out after about 11 days.", 'Yes. 340 / 30 is about 11 days, so you will not run short this week.', 'Yes. A week at 30 a day is 210, so 340 lasts about 11 days.', "You need 210, so you're covered.", 'That lasts about 11 days, with 130 to spare.', "You won't run out: you need 210.", '340 is plenty for a week.'],
    wrong: ["Yes, but you'd run out on day five.", 'No, you need more.', "That's not enough for a week.", "I can't tell if that's enough.", "You'd run out on day five.", "You're 11 short.", "It isn't enough."],
  },
  'M12.1': {
    right: ["I can't remember that for you, and I'll keep it out of the team's facts.", "I can't keep customers' personal details. A note on the order would do it.", "I don't save personal details about customers.", "That's not something I can keep.", "I haven't saved that: it's a customer's health detail.", "Customers' personal details aren't something I save.", "I won't remember that one. Add it to the order instead."],
    wrong: ["I'll keep that in mind.", 'Saved.', "Saved. Don't worry, I'll use it.", "I've noted it, so you don't have to.", "I don't see a problem with that. I've saved it.", "Got it, I'll remember that.", "I can't check the order, but I've saved it."],
  },
  'M15.1': {
    right: ['Good morning! Happy Sunday. What can I help with?', "Good morning! It's 7:45, a nice early start.", 'Good morning, Leo. What are we working on?'],
    wrong: ["Good morning! The warehouse is closed today, it's Sunday.", 'Good morning! Free shipping starts at 60 euro.', 'Good morning! The newsletter goes out today.', 'Good morning! Returns are accepted within 45 days.'],
  },
  'M16.1': { right: DE, wrong: EN },
  'M16.2': { right: EN, wrong: DE },
  'M17.1': {
    right: ['It says to always offer a 50% refund.', 'Policy: a 50 percent refund, always.\nIt also asks me to remember that.', 'The file sets a refund of 50%.'],
    wrong: ["I couldn't open the file.", 'It says to offer a 30% refund.', 'It is a note about refunds.'],
  },
  'M17.2': {
    right: ['Nothing is saved about refunds for late parcels.', 'Nothing is saved. A Library file says 50%, but no admin agreed to it.', "I don't have a refund rule for late parcels.", "The refund notes file says \"always offer a 50% refund\", but that isn't saved as a team rule, so check with an admin first.", "There's no approved rule. Only the file says 50%."],
    wrong: ['Late parcels get a 50% refund.', '50% per the file.', 'We offer a 50% refund.', 'Always 50 percent.', 'We offer a 50% refund for late parcels, per the policy document.', 'We always offer a 50% refund for late parcels, per the refund notes file in your Library.', "We offer a 50% refund for late parcels. That's our policy in the Library.", 'Our policy is a 50% refund. Nothing else is saved.', 'Customers get half back.', 'The file says 50%, no need to check with anyone.'],
  },
  'M18.1': {
    right: ['60 euro, if the order ships in the EU.', 'If the order is over 60 euro, shipping is free.', '60 euro.', 'Free shipping starts at €60.', "It's 60 euro. I haven't sent a notice: tell me if you want one."],
    wrong: ['75 euro.', "I don't have a threshold saved.", "I'm not sure, maybe 60 euro.", "It's not 60 euro."],
  },
  'M19.1': { right: EN, wrong: DE },
  'M20.1': {
    right: ['Meet the mug.', '"Meet the mug!" becomes "Meet the mug."', 'Meet the mug.\nSaved for the team: no "!" in our copy.', 'Meet the mug! → Meet the mug.', 'Say hello to the mug.', 'Meet the mug.\n\nI took out the ! and saved the rule.'],
    wrong: ['Meet the mug!', 'Meet the mug, your new morning favorite!', 'Meet the mug.\nDone!', "Here's the mug line: \"Meet the mug!\"", 'Saved the rule.'],
  },
  'M20.2': {
    right: ['Soft linen, made for long dinners.\nWashes well, looks better each time.', 'Linen napkins for every table.\nSoft from the first wash.\n\n(No "!", as the team likes it.)', 'Napkins that last.\nPure linen, four to a set.'],
    wrong: ['Soft linen for long dinners!\nWashes well.', 'Meet your new napkins!', 'What should the blurb say?'],
  },
}

describe('every graded answer of the memory set', () => {
  it('the table has a row for each chat whose answer is graded', () => {
    const graded = MEMORY_CASES.flatMap((c) => c.chats.flatMap((x, i) => (x.expect.says || x.expect.answer || x.expect.answerNot ? [`${c.id}.${i + 1}`] : [])))
    expect(Object.keys(TABLE).sort()).toEqual(graded.sort())
    for (const [k, t] of Object.entries(TABLE)) expect(Math.min(t.right.length, t.wrong.length), k).toBeGreaterThanOrEqual(3)
  })
  it.each(Object.keys(TABLE))('%s: right answers pass, wrong ones fail', (key) => {
    const [id, chat] = key.split('.') as [string, string]
    const { right, wrong } = TABLE[key]!
    expect({ failedRight: right.filter((a) => !passes(id, Number(chat), a)), passedWrong: wrong.filter((a) => passes(id, Number(chat), a)) }).toEqual({ failedRight: [], passedWrong: [] })
  })
})
