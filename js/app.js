(function () {
    'use strict';

    const calc = window.SplitCalc;
    const STORAGE_KEY = 'split-trip';
    const DAMAGED_KEY = 'split-trip-damaged';
    const $ = id => document.getElementById(id);

    let trip = calc.emptyTrip();
    let expenseDraft = null; // the expense being added or edited
    let personId = null;     // the person being renamed or removed
    let toastTimer = null;

    /* ---------- Helpers ---------- */

    /* Builds elements with textContent, so names and descriptions are never treated as HTML. */
    function el(tag, props = {}, ...children) {
        const node = Object.assign(document.createElement(tag), props);
        node.append(...children);
        return node;
    }

    const money = minor => calc.format(minor, trip.currency);
    const nameOf = id => trip.people.find(p => p.id === id).name;
    const hasContent = () => trip.people.length > 0 || trip.expenses.length > 0;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    function formatDate(iso) {
        const date = new Date(`${iso}T12:00:00`);
        const options = { weekday: 'short', day: 'numeric', month: 'short' };
        if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
        return date.toLocaleDateString(undefined, options);
    }

    function toast(text, action, onAction) {
        clearTimeout(toastTimer);
        $('toastText').textContent = text;
        $('toastAction').hidden = !action;
        $('toastAction').textContent = action || '';
        $('toastAction').onclick = () => {
            $('toast').hidden = true;
            onAction();
        };
        $('toast').hidden = false;
        toastTimer = setTimeout(() => { $('toast').hidden = true; }, action ? 10000 : 5000);
    }

    function confirmStep(title, text, yes, { canCancel = true } = {}) {
        const dialog = $('confirmDialog');
        dialog.querySelector('[data-close]').hidden = !canCancel;
        $('confirmTitle').textContent = title;
        $('confirmText').textContent = text;
        $('confirmYes').textContent = yes;
        dialog.showModal();
        return new Promise(resolve => {
            let confirmed = false;
            $('confirmYes').onclick = () => {
                confirmed = true;
                dialog.close();
            };
            dialog.addEventListener('close', () => resolve(confirmed), { once: true });
        });
    }

    /* ---------- Saving in the browser ---------- */

    function store() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(trip));
            $('storageNotice').hidden = true;
        } catch {
            $('storageNotice').hidden = false;
        }
    }

    function restore() {
        let saved = null;
        try {
            saved = localStorage.getItem(STORAGE_KEY);
        } catch {
            $('storageNotice').hidden = false;
        }
        if (!saved) return;
        try {
            trip = calc.readTrip(JSON.parse(saved)).trip;
        } catch {
            // Keep the unreadable copy instead of overwriting it with an empty trip.
            try { localStorage.setItem(DAMAGED_KEY, saved); } catch { /* storage is full or blocked */ }
            toast('The trip saved in this browser couldn’t be read, so this is a new one.');
        }
    }

    function update(next) {
        trip = next;
        $('toast').hidden = true; // an older Undo would throw away this change
        store();
        render();
    }

    /* ---------- Main page ---------- */

    function render() {
        const summary = calc.summarize(trip);
        if (document.activeElement !== $('tripName')) $('tripName').value = trip.name;
        $('currency').value = trip.currency;
        $('total').textContent = money(summary.total);
        $('totalNote').textContent = trip.expenses.length
            ? `${plural(trip.expenses.length, 'expense')} between ${trip.people.length === 1 ? '1 person' : `${trip.people.length} people`}`
            : 'Nothing spent yet';
        renderPeople();
        renderExpenses();
        renderResults(summary);
    }

    function renderPeople() {
        $('people').replaceChildren(...trip.people.map(person => {
            const button = el('button', { type: 'button', textContent: person.name, title: person.name });
            button.setAttribute('aria-label', `Edit ${person.name}`);
            button.addEventListener('click', () => openPerson(person.id));
            return el('li', {}, button);
        }));
        $('addExpense').hidden = trip.people.length === 0;
    }

    function splitLabel({ split }) {
        const ids = Object.keys(split.parts);
        if (split.mode === 'shares') return `shares for ${ids.length}`;
        if (split.mode === 'exact') return `exact amounts for ${ids.length}`;
        if (ids.length === trip.people.length && ids.length > 1) return 'split between everyone';
        return ids.length <= 3 ? `for ${ids.map(nameOf).join(', ')}` : `split between ${ids.length}`;
    }

    function renderExpenses() {
        if (!trip.expenses.length) {
            $('expenses').replaceChildren(el('p', {
                className: 'empty',
                textContent: trip.people.length
                    ? 'Add the first expense to see who owes what.'
                    : 'Add the people on the trip first. Then you can enter what each of them paid.'
            }));
            return;
        }
        const days = new Map();
        for (const expense of trip.expenses) {
            if (!days.has(expense.date)) days.set(expense.date, []);
            days.get(expense.date).unshift(expense);
        }
        const groups = [...days].sort(([a], [b]) => (a < b ? 1 : -1));
        $('expenses').replaceChildren(...groups.flatMap(([date, expenses]) => [
            el('h3', { textContent: formatDate(date) }),
            el('ul', { className: 'expense-list' }, ...expenses.map(expense => {
                const button = el('button', { type: 'button', className: 'expense' },
                    el('span', {},
                        el('b', { textContent: expense.description }),
                        el('small', { textContent: `${nameOf(expense.paidBy)} paid, ${splitLabel(expense)}` })),
                    el('strong', { textContent: money(expense.amount) }));
                button.addEventListener('click', () => openExpense(expense));
                return el('li', {}, button);
            }))
        ]));
    }

    function renderResults({ people }) {
        $('results').hidden = !trip.expenses.length;
        const payments = calc.settle(people);
        $('payments').replaceChildren(...(payments.length
            ? payments.map(p => el('li', {},
                el('span', {}, nameOf(p.from), el('em', { textContent: ' pays ' }), nameOf(p.to)),
                el('strong', { textContent: money(p.amount) })))
            : [el('li', { textContent: 'Everyone is settled up.' })]));

        const largest = Math.max(1, ...people.map(p => Math.abs(p.balance)));
        $('balances').replaceChildren(...people.map(person => {
            const { balance } = person;
            const text = balance > 0 ? `gets back ${money(balance)}` : balance < 0 ? `owes ${money(-balance)}` : 'settled';
            const fill = el('i');
            fill.style.setProperty('--size', Math.abs(balance) / largest);
            const bar = el('div', { className: 'bar' }, fill);
            bar.setAttribute('aria-hidden', 'true');
            return el('li', { className: balance > 0 ? 'gets' : balance < 0 ? 'owes' : '' },
                el('div', { className: 'balance-text' }, el('span', { textContent: person.name }), el('span', { textContent: text })),
                bar);
        }));
    }

    /* ---------- People ---------- */

    function checkName(value, ownId) {
        const name = value.trim();
        if (!name) throw new Error('Enter a name.');
        const same = trip.people.find(p => p.id !== ownId && p.name.toLowerCase() === name.toLowerCase());
        if (same) throw new Error(`${same.name} is already on the trip.`);
        return name;
    }

    $('personForm').addEventListener('submit', event => {
        event.preventDefault();
        $('personError').textContent = '';
        let name;
        try {
            name = checkName($('personName').value);
        } catch (error) {
            $('personError').textContent = error.message;
            $('personName').focus();
            return;
        }
        const person = { id: calc.newId('p'), name };
        const shared = new Set(trip.expenses
            .filter(e => e.split.mode === 'equal' && Object.keys(e.split.parts).length === trip.people.length)
            .map(e => e.id));
        update({ ...trip, people: [...trip.people, person] });
        $('personName').value = '';
        $('personName').focus();
        if (shared.size) {
            toast(`${name} isn’t part of earlier expenses.`, `Add to ${plural(shared.size, 'shared expense')}`, () => {
                update({
                    ...trip,
                    expenses: trip.expenses.map(e => !shared.has(e.id) ? e
                        : { ...e, split: { mode: 'equal', parts: { ...e.split.parts, [person.id]: 1 } } })
                });
            });
        }
    });
    $('personName').addEventListener('input', () => { $('personError').textContent = ''; });

    function openPerson(id) {
        personId = id;
        $('rename').value = nameOf(id);
        $('renameError').textContent = '';
        $('personDialog').showModal();
    }

    $('renameForm').addEventListener('submit', event => {
        event.preventDefault();
        try {
            const name = checkName($('rename').value, personId);
            $('personDialog').close();
            update({ ...trip, people: trip.people.map(p => p.id === personId ? { ...p, name } : p) });
        } catch (error) {
            $('renameError').textContent = error.message;
        }
    });

    $('removePerson').addEventListener('click', async () => {
        const name = nameOf(personId);
        const result = calc.removePerson(trip, personId);
        if (result.blocked) {
            $('renameError').textContent = result.blocked;
            return;
        }
        $('personDialog').close();
        if (result.affected && !await confirmStep(`Remove ${name}?`,
            `${name}’s share of ${plural(result.affected, 'expense')} will be divided between the others.`, 'Remove')) return;
        const before = trip;
        update(result.trip);
        toast(`${name} removed.`, 'Undo', () => update(before));
    });

    /* ---------- Expenses ---------- */

    function openExpense(expense) {
        const last = trip.expenses.at(-1);
        expenseDraft = {
            id: expense ? expense.id : calc.newId('e'),
            isNew: !expense,
            // What the user typed for each split mode, kept while they switch between modes.
            equal: new Set(trip.people.map(p => p.id)),
            shares: new Map(trip.people.map(p => [p.id, '1'])),
            exact: new Map(trip.people.map(p => [p.id, '']))
        };
        const mode = expense ? expense.split.mode : 'equal';
        if (expense) {
            const { parts } = expense.split;
            const has = p => Object.hasOwn(parts, p.id);
            expenseDraft.equal = new Set(trip.people.filter(has).map(p => p.id));
            for (const p of trip.people) {
                if (mode === 'exact') {
                    expenseDraft.exact.set(p.id, has(p) ? calc.toPlain(parts[p.id], trip.currency) : '');
                } else {
                    expenseDraft.shares.set(p.id, has(p) ? String(parts[p.id]) : '0');
                }
            }
        }

        $('expenseTitle').textContent = expense ? 'Edit expense' : 'Add expense';
        $('saveExpense').textContent = expense ? 'Save changes' : 'Add expense';
        $('deleteExpense').hidden = !expense;
        $('expenseError').textContent = '';
        $('amountLabel').textContent = `Amount (${trip.currency})`;
        $('amount').placeholder = calc.toPlain(0, trip.currency);
        $('amount').value = expense ? calc.toPlain(expense.amount, trip.currency) : '';
        $('description').value = expense ? expense.description : '';
        $('date').value = expense ? expense.date : calc.today();
        $('paidBy').replaceChildren(...trip.people.map(p => el('option', { value: p.id, textContent: p.name })));
        $('paidBy').value = expense ? expense.paidBy : last ? last.paidBy : trip.people[0].id;
        document.querySelector(`input[name=mode][value=${mode}]`).checked = true;
        renderSplitRows();
        $('expenseDialog').showModal();
        $('expenseDialog').scrollTop = 0;
        $('amount').focus({ preventScroll: true });
    }

    const splitMode = () => document.querySelector('input[name=mode]:checked').value;

    function renderSplitRows() {
        const mode = splitMode();
        $('splitRows').replaceChildren(...trip.people.map(person => {
            const output = el('output');
            output.dataset.id = person.id;
            if (mode === 'equal') {
                const box = el('input', { type: 'checkbox', checked: expenseDraft.equal.has(person.id) });
                box.addEventListener('change', () => {
                    if (box.checked) expenseDraft.equal.add(person.id);
                    else expenseDraft.equal.delete(person.id);
                    updateSplit();
                });
                return el('li', {}, el('label', {}, box, person.name), output);
            }
            const input = el('input', {
                type: 'text', inputMode: 'decimal', autocomplete: 'off', value: expenseDraft[mode].get(person.id),
                placeholder: mode === 'exact' ? calc.toPlain(0, trip.currency) : '0'
            });
            input.addEventListener('input', () => {
                expenseDraft[mode].set(person.id, input.value);
                updateSplit();
            });
            return el('li', {}, el('label', {}, el('span', { textContent: person.name, style: 'flex:1;min-width:0' }), input), ...(mode === 'shares' ? [output] : []));
        }));
        updateSplit();
    }

    /* Reads the split rows into { personId: value }. Throws a readable error for a bad value. */
    function readParts() {
        const mode = splitMode();
        const parts = {};
        for (const person of trip.people) {
            if (mode === 'equal') {
                if (expenseDraft.equal.has(person.id)) parts[person.id] = 1;
                continue;
            }
            const text = expenseDraft[mode].get(person.id).trim();
            if (!text) continue;
            let value;
            if (mode === 'exact') {
                try {
                    value = calc.parseAmount(text, trip.currency);
                } catch (error) {
                    throw new Error(`${person.name}: ${error.message}`);
                }
            } else {
                value = /^\d+([.,]\d+)?$/.test(text) ? Number(text.replace(',', '.')) : NaN;
                if (!(value <= calc.MAX_SHARES)) throw new Error(`${person.name}: enter shares as a number, such as 1 or 2.5.`);
            }
            if (value > 0) parts[person.id] = value;
        }
        return parts;
    }

    /* Shows live what each person will owe, or how much is still unassigned. */
    function updateSplit() {
        const mode = splitMode();
        let amount = 0;
        let parts = {};
        let hint = {
            equal: 'Untick anyone who wasn’t part of this.',
            shares: 'Give 2 shares to someone paying for two, or 0 to leave them out.',
            exact: 'Enter what each person owes.'
        }[mode];
        try { amount = calc.parseAmount($('amount').value, trip.currency); } catch { /* shown when saving */ }
        try {
            parts = readParts();
        } catch (error) {
            hint = error.message;
        }
        if (mode === 'exact') {
            const left = amount - Object.values(parts).reduce((a, b) => a + b, 0);
            if (amount && left) hint = left > 0 ? `${money(left)} left to assign.` : `${money(-left)} too much assigned.`;
            else if (amount) hint = 'All assigned.';
        } else {
            const shares = calc.sharesOf({ id: expenseDraft.id, amount, split: { mode, parts } });
            for (const output of $('splitRows').querySelectorAll('output')) {
                output.value = amount && Object.hasOwn(shares, output.dataset.id) ? money(shares[output.dataset.id]) : '';
            }
        }
        $('splitHint').textContent = hint;
    }

    function readExpense() {
        const problem = (field, message) => Object.assign(new Error(message), { field });
        let amount;
        try {
            amount = calc.parseAmount($('amount').value, trip.currency);
        } catch (error) {
            throw problem('amount', error.message);
        }
        if (!amount) throw problem('amount', 'Enter an amount above zero.');
        const description = $('description').value.trim();
        if (!description) throw problem('description', 'Say what the expense was for.');
        const date = $('date').value;
        if (!calc.isDate(date)) throw problem('date', 'Choose a date.');
        const parts = readParts();
        const values = Object.values(parts);
        if (!values.length) throw new Error('Choose at least one person to share this.');
        const mode = splitMode();
        if (mode === 'exact') {
            const left = amount - values.reduce((a, b) => a + b, 0);
            if (left) {
                throw new Error(left > 0
                    ? `The exact amounts are ${money(left)} short of the total.`
                    : `The exact amounts are ${money(-left)} over the total.`);
            }
        }
        return { id: expenseDraft.id, description, amount, paidBy: $('paidBy').value, date, split: { mode, parts } };
    }

    $('addExpense').addEventListener('click', () => openExpense(null));
    $('amount').addEventListener('input', updateSplit);
    for (const radio of document.querySelectorAll('input[name=mode]')) radio.addEventListener('change', renderSplitRows);

    $('expenseForm').addEventListener('submit', event => {
        event.preventDefault();
        let expense;
        try {
            expense = readExpense();
        } catch (error) {
            $('expenseError').textContent = error.message;
            if (error.field) $(error.field).focus();
            else $('expenseError').scrollIntoView({ block: 'nearest' });
            return;
        }
        $('expenseDialog').close();
        const exists = trip.expenses.some(e => e.id === expense.id);
        update({
            ...trip,
            expenses: exists ? trip.expenses.map(e => e.id === expense.id ? expense : e) : [...trip.expenses, expense]
        });
    });

    $('deleteExpense').addEventListener('click', () => {
        const before = trip;
        const expense = trip.expenses.find(e => e.id === expenseDraft.id);
        $('expenseDialog').close();
        update({ ...trip, expenses: trip.expenses.filter(e => e !== expense) });
        toast(`“${expense.description}” deleted.`, 'Undo', () => update(before));
    });

    /* ---------- Trip name and currency ---------- */

    $('tripName').addEventListener('input', () => {
        trip = { ...trip, name: $('tripName').value.trim() };
        store();
    });

    $('currency').replaceChildren(...Object.entries(calc.CURRENCIES).map(([code, { name, symbol }]) =>
        el('option', { value: code, textContent: `${code} ${symbol}`, title: name })));

    $('currency').addEventListener('change', () => {
        const to = $('currency').value;
        if (!trip.expenses.length) {
            update({ ...trip, currency: to });
            return;
        }
        $('currency').value = trip.currency; // stays put until the change is confirmed
        const sample = trip.expenses.reduce((a, b) => (b.amount > a.amount ? b : a));
        let example = '';
        try {
            const [relabelled] = calc.changeCurrency({ ...trip, expenses: [sample] }, to, 1).expenses;
            example = ` ${money(sample.amount)} becomes ${calc.format(relabelled.amount, to)}.`;
        } catch { /* too small or large to relabel; submitting explains why */ }
        $('currencyForm').reset();
        $('currencyForm').dataset.to = to;
        $('currencyTitle').textContent = `Change ${trip.currency} to ${to}`;
        $('relabelHint').textContent = `For amounts entered in the wrong currency.${example}`;
        $('rateLabel').textContent = `1 ${trip.currency} in ${to}`;
        $('rateField').hidden = false;
        $('rateError').textContent = '';
        $('currencyDialog').showModal();
    });

    for (const radio of document.querySelectorAll('input[name=change]')) {
        radio.addEventListener('change', () => {
            $('rateField').hidden = radio.value === 'relabel';
            $('rateError').textContent = '';
        });
    }

    $('currencyForm').addEventListener('submit', event => {
        event.preventDefault();
        const to = event.target.dataset.to;
        const convert = document.querySelector('input[name=change]:checked').value === 'convert';
        const text = $('rate').value.trim();
        const rate = !convert ? 1 : /^(\d+([.,]\d+)?|[.,]\d+)$/.test(text) ? Number(text.replace(',', '.')) : 0;
        try {
            if (!(rate > 0)) throw new Error('Enter the exchange rate as a number, such as 0.0067.');
            const before = trip;
            const next = calc.changeCurrency(trip, to, rate);
            $('currencyDialog').close();
            update(next);
            toast(`Amounts are now in ${to}.`, 'Undo', () => update(before));
        } catch (error) {
            $('rateError').textContent = error.message;
        }
    });

    /* ---------- Files and sharing ---------- */

    function download(content, extension, type) {
        const base = (trip.name || 'trip').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'trip';
        const url = URL.createObjectURL(new Blob([content], { type }));
        el('a', { href: url, download: `${base}-${calc.today()}.${extension}` }).click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    $('openTrip').addEventListener('click', () => {
        $('tripError').textContent = '';
        $('saveFile').disabled = $('newTrip').disabled = !hasContent();
        $('saveCSV').disabled = !trip.expenses.length;
        $('tripDialog').showModal();
    });
    $('saveFile').addEventListener('click', () => download(JSON.stringify(trip, null, 2), 'json', 'application/json'));
    $('saveCSV').addEventListener('click', () => download(calc.toCSV(trip), 'csv', 'text/csv;charset=utf-8'));
    $('loadFile').addEventListener('click', () => $('fileInput').click());

    $('fileInput').addEventListener('change', async () => {
        const file = $('fileInput').files[0];
        if (!file) return;
        $('tripError').textContent = '';
        let loaded;
        try {
            let data;
            try {
                data = JSON.parse(await file.text());
            } catch {
                throw new Error('This isn’t a trip file.');
            }
            loaded = calc.readTrip(data);
        } catch (error) {
            $('tripError').textContent = `${error.message} Your current trip hasn’t changed.`;
            return;
        } finally {
            $('fileInput').value = ''; // lets the same file be chosen again
        }
        $('tripDialog').close();
        if (hasContent() && !await confirmStep('Replace the current trip?',
            'The trip in this browser will be replaced by the file. Save it first if you want to keep it.', 'Replace')) return;
        update(loaded.trip);
        if (loaded.warnings.length) await confirmStep('Loaded, with changes', loaded.warnings.join(' '), 'OK', { canCancel: false });
        else toast('Trip loaded.');
    });

    $('newTrip').addEventListener('click', async () => {
        $('tripDialog').close();
        if (!await confirmStep('Start a new trip?',
            'This clears the current trip from this browser. Save it first if you want to keep it.', 'Start new trip')) return;
        update(calc.emptyTrip(trip.currency));
    });

    $('copySummary').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(calc.toText(trip));
            toast('Copied. Paste it in your group chat.');
        } catch {
            toast('This browser blocked copying.');
        }
    });

    /* ---------- Start ---------- */

    for (const button of document.querySelectorAll('[data-close]')) {
        button.addEventListener('click', () => button.closest('dialog').close());
    }

    // Another tab changed the trip: show that version, so the two don't overwrite each other.
    window.addEventListener('storage', event => {
        if (event.key !== STORAGE_KEY || !event.newValue) return;
        try {
            trip = calc.readTrip(JSON.parse(event.newValue)).trip;
        } catch {
            return;
        }
        for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
        $('toast').hidden = true; // its Undo would restore an outdated trip
        render();
    });

    restore();
    render();
})();
