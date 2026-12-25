/*
 * Money logic for Split. No DOM access, so it can be tested with `node --test`.
 *
 * All amounts are integers in the currency's smallest unit (yen, cents), which
 * keeps every split and settlement exact.
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.SplitCalc = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const CURRENCIES = {
        JPY: { symbol: '¥', name: 'Japanese Yen', decimals: 0 },
        USD: { symbol: '$', name: 'US Dollar', decimals: 2 },
        EUR: { symbol: '€', name: 'Euro', decimals: 2 },
        GBP: { symbol: '£', name: 'British Pound', decimals: 2 },
        CAD: { symbol: 'C$', name: 'Canadian Dollar', decimals: 2 },
        AUD: { symbol: 'A$', name: 'Australian Dollar', decimals: 2 },
        CNY: { symbol: '¥', name: 'Chinese Yuan', decimals: 2 },
        KRW: { symbol: '₩', name: 'South Korean Won', decimals: 0 },
        SGD: { symbol: 'S$', name: 'Singapore Dollar', decimals: 2 },
        HKD: { symbol: 'HK$', name: 'Hong Kong Dollar', decimals: 2 }
    };
    const MAX_AMOUNT = 1e11;
    const MAX_SHARES = 1000;
    // Above this many people the exact search for fewest payments gets slow.
    const MAX_EXACT_SETTLE = 14;

    const isCurrency = code => typeof code === 'string' && Object.hasOwn(CURRENCIES, code);
    const scale = currency => 10 ** CURRENCIES[currency].decimals;
    const sum = numbers => numbers.reduce((a, b) => a + b, 0);

    function newId(prefix) {
        const bytes = crypto.getRandomValues(new Uint8Array(8));
        return `${prefix}_${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
    }

    function emptyTrip(currency = 'JPY') {
        return { version: 2, name: '', currency, people: [], expenses: [] };
    }

    /* ---------- Amounts ---------- */

    function toPlain(minor, currency) {
        return (minor / scale(currency)).toFixed(CURRENCIES[currency].decimals);
    }

    function format(minor, currency) {
        const { symbol, decimals } = CURRENCIES[currency];
        const digits = (Math.abs(minor) / scale(currency)).toLocaleString(undefined, {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals
        });
        return `${minor < 0 ? '-' : ''}${symbol}${digits}`;
    }

    /* Reads typed amounts such as "1,200", "12.50" and "12,50". Throws a readable error. */
    function parseAmount(text, currency) {
        const { decimals, name } = CURRENCIES[currency];
        let value = String(text).replace(/\s/g, '');
        if (!value) throw new Error('Enter an amount.');

        if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(value)) value = value.replace(/,/g, '');
        else if (/^\d{1,3}(\.\d{3})+,\d+$/.test(value)) value = value.replace(/\./g, '').replace(',', '.');
        else if (/^\d+,\d+$/.test(value)) value = value.replace(',', '.');

        const match = /^(\d+)(?:\.(\d*))?$|^\.(\d+)$/.exec(value);
        if (!match) throw new Error('Enter a number, such as 1200 or 12.50.');
        const whole = match[1] || '0';
        const fraction = match[2] || match[3] || '';
        if (fraction.length > decimals) {
            throw new Error(decimals === 0
                ? `${name} has no decimals. Enter a whole number.`
                : `Use at most ${decimals} decimal places.`);
        }
        const minor = Number(whole) * 10 ** decimals + Number(fraction.padEnd(decimals, '0') || 0);
        if (minor > MAX_AMOUNT) throw new Error('That amount is too large.');
        return minor;
    }

    /* ---------- Splitting ---------- */

    /*
     * Divides `total` by weight into integers that always add up to `total`.
     * Leftover units go to the largest remainders; `offset` rotates ties so the
     * same person doesn't pay the extra yen or cent every time.
     */
    function allocate(total, weights, offset = 0) {
        const weightSum = sum(weights);
        if (!(weightSum > 0)) return weights.map(() => 0);
        const exact = weights.map(w => (total * w) / weightSum);
        const result = exact.map(Math.floor);
        const count = weights.length;
        const order = weights
            .map((w, i) => i)
            .filter(i => weights[i] > 0)
            .sort((a, b) => {
                const diff = (exact[b] - result[b]) - (exact[a] - result[a]);
                if (Math.abs(diff) > 1e-6) return diff;
                return ((a + offset) % count) - ((b + offset) % count);
            });
        let left = total - sum(result);
        for (let i = 0; left > 0; i = (i + 1) % order.length, left--) result[order[i]]++;
        return result;
    }

    function hash(text) {
        let h = 0;
        for (const c of text) h = (h * 31 + c.codePointAt(0)) >>> 0;
        return h;
    }

    /* What each participant owes for one expense: { personId: minorUnits }. */
    function sharesOf(expense) {
        const ids = Object.keys(expense.split.parts);
        const weights = ids.map(id => expense.split.parts[id]);
        const amounts = expense.split.mode === 'exact'
            ? weights
            : allocate(expense.amount, weights, hash(expense.id) % (ids.length || 1));
        return Object.fromEntries(ids.map((id, i) => [id, amounts[i]]));
    }

    /* Per person: paid, share and balance (positive means they get money back). */
    function summarize(trip) {
        const rows = new Map(trip.people.map(p => [p.id, { ...p, paid: 0, share: 0, balance: 0 }]));
        for (const expense of trip.expenses) {
            rows.get(expense.paidBy).paid += expense.amount;
            for (const [id, share] of Object.entries(sharesOf(expense))) rows.get(id).share += share;
        }
        const people = [...rows.values()];
        for (const row of people) row.balance = row.paid - row.share;
        return { total: sum(trip.expenses.map(e => e.amount)), people };
    }

    /* ---------- Settling up ---------- */

    /*
     * Turns balances into payments. A group of n people whose balances add up to
     * zero needs at most n - 1 payments, so splitting everyone into as many
     * zero-sum groups as possible gives the fewest payments.
     */
    function settle(balances) {
        const open = balances.filter(b => b.balance !== 0).map(b => ({ id: b.id, balance: b.balance }));
        const groups = open.length <= MAX_EXACT_SETTLE ? zeroSumGroups(open) : [open];
        return groups.flatMap(settleGroup).sort((a, b) => b.amount - a.amount);
    }

    function zeroSumGroups(open) {
        const size = 1 << open.length;
        const sums = new Array(size).fill(0);
        const best = new Array(size).fill(0);
        const last = new Array(size).fill(-1);
        for (let mask = 1; mask < size; mask++) {
            const low = 31 - Math.clz32(mask & -mask);
            sums[mask] = sums[mask & (mask - 1)] + open[low].balance;
            let most = -1;
            for (let i = 0; i < open.length; i++) {
                if (mask & (1 << i) && best[mask ^ (1 << i)] > most) {
                    most = best[mask ^ (1 << i)];
                    last[mask] = i;
                }
            }
            best[mask] = most + (sums[mask] === 0 ? 1 : 0);
        }
        const groups = [];
        let group = [];
        for (let mask = size - 1; mask; mask ^= 1 << last[mask]) {
            if (sums[mask] === 0 && group.length) {
                groups.push(group);
                group = [];
            }
            group.push(open[last[mask]]);
        }
        if (group.length) groups.push(group);
        return groups;
    }

    function settleGroup(group) {
        const debtors = group.filter(p => p.balance < 0).map(p => ({ id: p.id, left: -p.balance }));
        const creditors = group.filter(p => p.balance > 0).map(p => ({ id: p.id, left: p.balance }));
        const payments = [];
        while (debtors.length && creditors.length) {
            debtors.sort((a, b) => b.left - a.left);
            creditors.sort((a, b) => b.left - a.left);
            const amount = Math.min(debtors[0].left, creditors[0].left);
            payments.push({ from: debtors[0].id, to: creditors[0].id, amount });
            debtors[0].left -= amount;
            creditors[0].left -= amount;
            if (!debtors[0].left) debtors.shift();
            if (!creditors[0].left) creditors.shift();
        }
        return payments;
    }

    /* ---------- Changing a trip ---------- */

    /* Rate is how many units of `to` one unit of the current currency buys; 1 only relabels. */
    function changeCurrency(trip, to, rate) {
        const factor = (rate * scale(to)) / scale(trip.currency);
        const expenses = trip.expenses.map(expense => {
            const amount = Math.round(expense.amount * factor);
            if (amount < 1) throw new Error(`“${expense.description}” would become zero at that rate.`);
            if (amount > MAX_AMOUNT) throw new Error(`“${expense.description}” would become too large at that rate.`);
            let { parts } = expense.split;
            if (expense.split.mode === 'exact') {
                const ids = Object.keys(parts);
                const converted = allocate(amount, ids.map(id => parts[id]));
                parts = Object.fromEntries(ids.map((id, i) => [id, converted[i]]).filter(([, v]) => v > 0));
            }
            return { ...expense, amount, split: { ...expense.split, parts } };
        });
        return { ...trip, currency: to, expenses };
    }

    /*
     * Removing someone must never change what others paid. Returns either
     * { blocked: reason } or { trip, affected } with their shares passed on.
     */
    function removePerson(trip, id) {
        const { name } = trip.people.find(p => p.id === id);
        const list = expenses => expenses.map(e => `“${e.description}”`).join(', ');
        const paid = trip.expenses.filter(e => e.paidBy === id);
        if (paid.length) {
            return { blocked: `${name} paid for ${list(paid)}. Change who paid or delete those expenses first.` };
        }
        const shared = trip.expenses.filter(e => Object.hasOwn(e.split.parts, id));
        const stuck = shared.filter(e => e.split.mode === 'exact' || Object.keys(e.split.parts).length === 1);
        if (stuck.length) {
            return { blocked: `${name} has a share of ${list(stuck)} that can’t be passed on automatically. Edit those expenses first.` };
        }
        const expenses = trip.expenses.map(expense => {
            if (!shared.includes(expense)) return expense;
            const { [id]: removed, ...parts } = expense.split.parts;
            return { ...expense, split: { ...expense.split, parts } };
        });
        return {
            trip: { ...trip, people: trip.people.filter(p => p.id !== id), expenses },
            affected: shared.length
        };
    }

    /* ---------- Loading files ---------- */

    function isDate(text) {
        if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
        const date = new Date(`${text}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
    }

    function today() {
        const now = new Date();
        return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    }

    /* Older files hold dates as the browser displayed them, e.g. 12/24/2026 or 24.12.2026. */
    function parseLocalDate(text, locale) {
        const numbers = String(text).match(/\d+/g);
        if (!numbers || numbers.length !== 3) return null;
        const order = numbers[0].length === 4
            ? ['year', 'month', 'day']
            : new Intl.DateTimeFormat(locale).formatToParts(new Date())
                .map(p => p.type).filter(t => ['year', 'month', 'day'].includes(t));
        const part = type => numbers[order.indexOf(type)].padStart(2, '0');
        const iso = `${part('year')}-${part('month')}-${part('day')}`;
        return isDate(iso) ? iso : null;
    }

    const fail = message => { throw new Error(message); };
    const cleanText = (value, what) => (typeof value === 'string' && value.trim()) || fail(`${what} is missing.`);

    /*
     * Checks a saved trip completely before anything is replaced.
     * Returns { trip, warnings }, or throws an error that can be shown as is.
     */
    function readTrip(data, locale) {
        if (!data || typeof data !== 'object' || !Array.isArray(data.people) || !Array.isArray(data.expenses)) {
            fail('This isn’t a trip file.');
        }
        return data.version === undefined ? readOldTrip(data, locale) : readCurrentTrip(data);
    }

    function readCurrentTrip(data) {
        if (data.version !== 2) fail('This trip was saved by a newer version of Split.');
        if (!isCurrency(data.currency)) fail('The trip’s currency isn’t supported.');

        const ids = new Set();
        const people = data.people.map(person => {
            const id = person?.id;
            if (typeof id !== 'string' || !/^p_[a-z0-9]+$/.test(id) || ids.has(id)) fail('The list of people is damaged.');
            ids.add(id);
            return { id, name: cleanText(person.name, 'A person’s name') };
        });

        const expenseIds = new Set();
        const expenses = data.expenses.map(expense => {
            const description = cleanText(expense?.description, 'An expense description');
            const damaged = () => fail(`The expense “${description}” is damaged.`);
            const { id, amount, paidBy, date, split } = expense;
            if (typeof id !== 'string' || !id || expenseIds.has(id)) damaged();
            expenseIds.add(id);
            if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_AMOUNT) damaged();
            if (!ids.has(paidBy) || !isDate(date)) damaged();
            if (!split || !['equal', 'shares', 'exact'].includes(split.mode)) damaged();
            const parts = Object.entries(split.parts || {});
            const valid = ([person, value]) => ids.has(person) && (
                split.mode === 'equal' ? value === 1
                    : split.mode === 'shares' ? typeof value === 'number' && value > 0 && value <= MAX_SHARES
                        : Number.isSafeInteger(value) && value > 0);
            if (!parts.length || !parts.every(valid)) damaged();
            if (split.mode === 'exact' && sum(parts.map(([, v]) => v)) !== amount) damaged();
            return { id, description, amount, paidBy, date, split: { mode: split.mode, parts: Object.fromEntries(parts) } };
        });

        const name = typeof data.name === 'string' ? data.name : '';
        return { trip: { version: 2, name, currency: data.currency, people, expenses }, warnings: [] };
    }

    /* The first version of the app: people are names, amounts are decimals, everyone shares everything. */
    function readOldTrip(data, locale) {
        const currency = data.currency ?? 'JPY';
        if (!isCurrency(currency)) fail('The trip’s currency isn’t supported.');
        const trip = emptyTrip(currency);
        const byName = new Map();
        const add = name => {
            const person = { id: newId('p'), name };
            byName.set(name, person);
            trip.people.push(person);
            return person;
        };
        for (const value of data.people) {
            const name = cleanText(value, 'A person’s name');
            if (byName.has(name)) fail(`Two people are called ${name}.`);
            add(name);
        }
        const everyone = trip.people.map(p => p.id);
        if (data.expenses.length && !everyone.length) fail('The trip has expenses but no people.');

        const missing = new Set();
        let badDates = 0;
        let rounded = 0;
        let otherCurrency = 0;
        for (const expense of data.expenses) {
            const description = cleanText(expense?.description, 'An expense description');
            const exact = Number(expense.amount) * scale(currency);
            const amount = Math.round(exact);
            if (!(amount >= 1 && amount <= MAX_AMOUNT)) fail(`The amount of “${description}” isn’t valid.`);
            if (Math.abs(exact - amount) > 1e-6 * Math.max(1, amount)) rounded++;
            if (expense.currency && expense.currency !== currency) otherCurrency++;
            const payer = cleanText(expense.paidBy, `Who paid for “${description}”`);
            if (!byName.has(payer)) {
                missing.add(payer);
                add(payer);
            }
            const date = parseLocalDate(expense.date, locale);
            if (!date) badDates++;
            trip.expenses.push({
                id: newId('e'),
                description,
                amount,
                paidBy: byName.get(payer).id,
                date: date || today(),
                split: { mode: 'equal', parts: Object.fromEntries(everyone.map(id => [id, 1])) }
            });
        }

        const warnings = [];
        if (missing.size) warnings.push(`${[...missing].join(', ')} paid but wasn’t in the list of people, so I added them without a share.`);
        if (otherCurrency) warnings.push(`${otherCurrency} expense(s) were entered in a different currency than ${currency}. Check their amounts.`);
        if (rounded) warnings.push(`${rounded} amount(s) were rounded to whole ${currency} units.`);
        if (badDates) warnings.push(`${badDates} date(s) couldn’t be read and were set to today.`);
        return { trip, warnings };
    }

    /* ---------- Reports ---------- */

    /* Quotes text and stops spreadsheets from running it as a formula. */
    function csvText(value) {
        const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
        return `"${safe.replace(/"/g, '""')}"`;
    }

    function toCSV(trip) {
        const { total, people } = summarize(trip);
        const plain = minor => toPlain(minor, trip.currency);
        const nameOf = id => trip.people.find(p => p.id === id).name;
        const rows = [
            ['Trip', csvText(trip.name || 'Untitled trip')],
            ['Currency', trip.currency],
            ['Total', plain(total)],
            [],
            ['Expenses'],
            ['Date', 'Description', 'Paid by', 'Amount', ...people.map(p => csvText(`${p.name}’s share`))],
            ...trip.expenses.map(e => {
                const shares = sharesOf(e);
                return [e.date, csvText(e.description), csvText(nameOf(e.paidBy)), plain(e.amount),
                    ...people.map(p => plain(shares[p.id] || 0))];
            }),
            [],
            ['Balances'],
            ['Person', 'Paid', 'Share', 'Balance'],
            ...people.map(p => [csvText(p.name), plain(p.paid), plain(p.share), plain(p.balance)]),
            [],
            ['Payments'],
            ['From', 'To', 'Amount'],
            ...settle(people).map(p => [csvText(nameOf(p.from)), csvText(nameOf(p.to)), plain(p.amount)])
        ];
        // The byte order mark makes Excel read accents and currency symbols correctly.
        return '\uFEFF' + rows.map(r => r.join(',')).join('\r\n') + '\r\n';
    }

    function toText(trip) {
        const { total, people } = summarize(trip);
        const nameOf = id => trip.people.find(p => p.id === id).name;
        const payments = settle(people);
        return [
            `${trip.name || 'Trip'}: ${format(total, trip.currency)} (${trip.currency}) in total`,
            ...(payments.length
                ? payments.map(p => `${nameOf(p.from)} pays ${nameOf(p.to)} ${format(p.amount, trip.currency)}`)
                : ['Everyone is settled up.'])
        ].join('\n');
    }

    return {
        CURRENCIES, MAX_SHARES, newId, emptyTrip, today, isDate, parseLocalDate,
        toPlain, format, parseAmount, allocate, sharesOf, summarize, settle,
        changeCurrency, removePerson, readTrip, toCSV, toText
    };
});
