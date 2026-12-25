const test = require('node:test');
const assert = require('node:assert/strict');
const calc = require('../js/calc.js');

const sum = list => list.reduce((a, b) => a + b, 0);
const PEOPLE = ['ann', 'ben', 'cy', 'dee'].map(n => ({ id: `p_${n}`, name: n }));

function trip(expenses, { currency = 'JPY', people = PEOPLE } = {}) {
    return {
        version: 2, name: 'Test', currency, people,
        expenses: expenses.map(([amount, payer, parts, mode = 'equal'], i) => ({
            id: `e_${i}`, description: `Expense ${i}`, amount, paidBy: `p_${payer}`, date: '2026-01-02',
            split: {
                mode,
                parts: Array.isArray(parts)
                    ? Object.fromEntries(parts.map(n => [`p_${n}`, 1]))
                    : Object.fromEntries(Object.entries(parts).map(([n, v]) => [`p_${n}`, v]))
            }
        }))
    };
}
const balances = t => Object.fromEntries(calc.summarize(t).people.map(p => [p.name, p.balance]));

test('parses typed amounts without guessing', () => {
    assert.equal(calc.parseAmount('1,200', 'JPY'), 1200);
    assert.equal(calc.parseAmount('12.50', 'USD'), 1250);
    assert.equal(calc.parseAmount('12,5', 'EUR'), 1250);
    assert.equal(calc.parseAmount('1.234,56', 'EUR'), 123456);
    assert.equal(calc.parseAmount('1,234.56', 'USD'), 123456);
    assert.equal(calc.parseAmount('.5', 'USD'), 50);
    assert.equal(calc.parseAmount('0.29', 'USD'), 29);
    for (const [text, currency] of [['', 'USD'], ['-5', 'USD'], ['1e3', 'USD'], ['1.234', 'USD'], ['10.5', 'JPY'], ['abc', 'USD'], ['.', 'USD'], ['9999999999999', 'JPY']]) {
        assert.throws(() => calc.parseAmount(text, currency), undefined, text);
    }
});

test('shares always add up to the amount', () => {
    for (let total = 1; total < 200; total++) {
        for (const weights of [[1, 1, 1], [1, 2, 3, 0], [0.1, 0.2, 0.7], [1.5, 1, 1]]) {
            const parts = calc.allocate(total, weights, total);
            assert.equal(sum(parts), total);
            weights.forEach((w, i) => {
                assert.ok(Math.abs(parts[i] - (total * w) / sum(weights)) < 1.000001);
                if (!w) assert.equal(parts[i], 0);
            });
        }
    }
});

test('the extra unit rotates between people', () => {
    const extra = new Set([0, 1, 2].map(o => calc.allocate(100, [1, 1, 1], o).indexOf(34)));
    assert.equal(extra.size, 3);
});

test('100 yen between three people balances to zero', () => {
    const values = Object.values(balances(trip([[100, 'ann', ['ann', 'ben', 'cy']]])));
    assert.equal(sum(values), 0);
    assert.deepEqual(calc.settle(calc.summarize(trip([[3, 'ann', ['ann', 'ben', 'cy', 'dee']]])).people).length, 2);
});

test('supports subsets, shares and exact amounts', () => {
    assert.deepEqual(balances(trip([
        [900, 'ann', ['ben', 'cy']],
        [400, 'ben', { ann: 1, dee: 3 }, 'shares'],
        [100, 'dee', { cy: 70, dee: 30 }, 'exact']
    ])), { ann: 800, ben: -50, cy: -520, dee: -230 });
});

test('settling clears every balance', () => {
    let seed = 7;
    const random = n => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 200; round++) {
        const count = 2 + random(round % 20 === 0 ? 18 : 7);
        const list = Array.from({ length: count }, (_, i) => ({ id: `p_${i}`, balance: random(2001) - 1000 }));
        list[0].balance -= sum(list.map(p => p.balance));
        const left = new Map(list.map(p => [p.id, p.balance]));
        const payments = calc.settle(list);
        for (const p of payments) {
            assert.ok(p.amount > 0 && p.from !== p.to);
            left.set(p.from, left.get(p.from) + p.amount);
            left.set(p.to, left.get(p.to) - p.amount);
        }
        assert.ok([...left.values()].every(v => v === 0));
        assert.ok(payments.length <= Math.max(0, count - 1));
    }
});

test('settling finds the fewest payments where largest-first does not', () => {
    // {6,-6}, {5,-3,-2} and {4,-4} settle separately in 4 payments; largest-first needs 5.
    const list = [5, 6, 4, -3, -2, -6, -4].map((balance, i) => ({ id: `p_${i}`, balance }));
    assert.equal(calc.settle(list).length, 4);
});

test('changing currency converts or relabels, and exact splits still add up', () => {
    const t = trip([[1000, 'ann', { ann: 333, ben: 333, cy: 334 }, 'exact'], [101, 'ben', ['ann', 'ben']]]);
    const converted = calc.changeCurrency(t, 'USD', 0.0067);
    assert.deepEqual(converted.expenses.map(e => e.amount), [670, 68]);
    assert.equal(sum(Object.values(converted.expenses[0].split.parts)), 670);
    assert.equal(calc.changeCurrency(t, 'USD', 1).expenses[0].amount, 100000);
    assert.throws(() => calc.changeCurrency(t, 'USD', 0.000001), /zero/);
    calc.readTrip(converted);
});

test('removing a person never deletes what was paid', () => {
    const t = trip([[900, 'ann', ['ann', 'ben', 'cy']], [100, 'ben', { cy: 100 }, 'exact']]);
    assert.match(calc.removePerson(t, 'p_ann').blocked, /paid for/);
    assert.match(calc.removePerson(t, 'p_cy').blocked, /Edit those/);
    assert.equal(calc.removePerson(t, 'p_dee').affected, 0);
    const shared = trip([[900, 'ann', ['ann', 'ben', 'cy']]]);
    const result = calc.removePerson(shared, 'p_cy');
    assert.equal(result.affected, 1);
    assert.deepEqual(balances(result.trip), { ann: 450, ben: -450, dee: 0 });
});

test('a saved trip loads back unchanged', () => {
    const t = trip([[900, 'ann', ['ann', 'ben']], [100, 'ben', { cy: 1.5, dee: 1 }, 'shares']]);
    assert.deepEqual(calc.readTrip(JSON.parse(JSON.stringify(t))), { trip: t, warnings: [] });
});

test('damaged trips are rejected', () => {
    const good = () => trip([[900, 'ann', { ann: 900 }, 'exact']]);
    const cases = [
        () => null,
        () => ({}),
        () => ({ ...good(), version: 3 }),
        () => ({ ...good(), currency: 'constructor' }),
        () => ({ ...good(), people: [PEOPLE[0], PEOPLE[0]] }),
        () => ({ ...good(), people: [null] }),
        ...[{ paidBy: 'p_gone' }, { amount: '900' }, { amount: -1 }, { date: '2026-02-30' }, { amount: 901 },
            { split: { mode: 'equal', parts: {} } }, { split: { mode: 'equal', parts: { p_gone: 1 } } }, { description: '' }
        ].map(change => () => { const t = good(); Object.assign(t.expenses[0], change); return t; })
    ];
    cases.forEach((make, i) => assert.throws(() => calc.readTrip(make()), Error, `case ${i}`));
});

test('files from the first version still load', () => {
    const { trip: t, warnings } = calc.readTrip({
        people: ['Ann', "O'Brien"], currency: 'USD',
        expenses: [
            { id: 1, description: 'Taxi', amount: 10.1, paidBy: 'Ann', currency: 'USD', date: '12/24/2026' },
            { id: 2, description: 'Food', amount: 20, paidBy: 'Gone', currency: 'JPY', date: 'x' }
        ]
    }, 'en-US');
    assert.equal(t.expenses[0].amount, 1010);
    assert.equal(t.expenses[0].date, '2026-12-24');
    assert.deepEqual(calc.summarize(t).people.map(p => p.balance), [-495, -1505, 2000]);
    assert.equal(warnings.length, 3);
    calc.readTrip(t);
});

test('reads dates in the order the browser displayed them', () => {
    assert.equal(calc.parseLocalDate('24.12.2026', 'de-DE'), '2026-12-24');
    assert.equal(calc.parseLocalDate('03/04/2026', 'en-GB'), '2026-04-03');
    assert.equal(calc.parseLocalDate('2026/3/4', 'ja-JP'), '2026-03-04');
    assert.equal(calc.parseLocalDate('24/12/2026', 'en-US'), null);
});

test('CSV escapes quotes and formulas', () => {
    const t = trip([[900, 'ann', ['ann', 'ben']]]);
    t.expenses[0].description = 'Dinner "La Mar"';
    t.name = '=1+1';
    const csv = calc.toCSV(t);
    assert.ok(csv.includes('"Dinner ""La Mar"""'));
    assert.ok(csv.includes(`"'=1+1"`));
    assert.ok(csv.includes('"ben","ann",450\r\n'));
});
