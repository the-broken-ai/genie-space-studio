// @ts-check
// The chat webview. Server and user text is only ever assigned with textContent/createTextNode;
// innerHTML is deliberately never used. The extension validates every message it receives.
(function () {
  const vscode = acquireVsCodeApi();
  const transcriptEl = document.getElementById('transcript');
  const statusEl = document.getElementById('status');
  const composer = document.getElementById('composer');
  const sendButton = document.getElementById('send');
  const titleEl = document.getElementById('space-title');
  const metaEl = document.getElementById('space-meta');
  const newButton = document.getElementById('new-conversation');
  const exportButton = document.getElementById('export');

  const saved = vscode.getState();
  /** @type {{ transcript: Array<Record<string, any>> }} */
  const state = saved && Array.isArray(saved.transcript) ? saved : { transcript: [] };
  let busy = false;

  function save() {
    vscode.setState({ transcript: state.transcript });
  }

  function post(message) {
    vscode.postMessage(message);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  function button(label, className, onClick) {
    const node = el('button', className, label);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  function scrollToEndIfNeeded(force) {
    const distance = transcriptEl.scrollHeight - transcriptEl.scrollTop - transcriptEl.clientHeight;
    if (force || distance < 80) {
      transcriptEl.scrollTop = transcriptEl.scrollHeight;
    }
  }

  // ---------------------------------------------------------------- markdown

  function appendInline(parent, text) {
    const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    let match;
    while ((match = pattern.exec(text))) {
      if (match.index > last) {
        parent.appendChild(document.createTextNode(text.slice(last, match.index)));
      }
      const token = match[0];
      if (token.startsWith('**')) {
        const strong = document.createElement('strong');
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      } else {
        const code = document.createElement('code');
        code.textContent = token.slice(1, -1);
        parent.appendChild(code);
      }
      last = match.index + token.length;
    }
    if (last < text.length) {
      parent.appendChild(document.createTextNode(text.slice(last)));
    }
  }

  /** A tiny markdown subset: paragraphs, **bold**, `code`, and "- " bullet lists. */
  function renderRichText(parent, text) {
    const blocks = String(text).replace(/\r\n/g, '\n').split(/\n{2,}/);
    for (const block of blocks) {
      const lines = block.split('\n').filter((line) => line.trim().length > 0);
      if (lines.length === 0) {
        continue;
      }
      if (lines.every((line) => /^\s*[-*]\s+/.test(line))) {
        const list = el('ul', 'rich-list');
        for (const line of lines) {
          const item = document.createElement('li');
          appendInline(item, line.replace(/^\s*[-*]\s+/, ''));
          list.appendChild(item);
        }
        parent.appendChild(list);
      } else {
        const paragraph = el('p', 'rich-paragraph');
        appendInline(paragraph, lines.join(' '));
        parent.appendChild(paragraph);
      }
    }
  }

  // --------------------------------------------------------------- rendering

  function errorBox(message, type) {
    const box = el('div', 'error-box');
    box.appendChild(el('strong', null, type ? `Error (${type})` : 'Error'));
    box.appendChild(el('p', null, message || 'Genie reported an error.'));
    return box;
  }

  function actionRow(actions) {
    const row = el('div', 'actions');
    for (const action of actions) {
      row.appendChild(button(action.label, 'secondary', action.onClick));
    }
    return row;
  }

  function sqlBlock(query, question, index, count) {
    const box = el('div', 'sql-block');
    if (count > 1) {
      box.appendChild(
        el('div', 'sql-heading', `Query ${index + 1}${query.sqlTitle ? ` — ${query.sqlTitle}` : ''}`),
      );
    } else if (query.sqlTitle) {
      box.appendChild(el('div', 'sql-title', query.sqlTitle));
    }
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = query.sql;
    pre.appendChild(code);
    box.appendChild(pre);
    if (query.description) {
      box.appendChild(el('p', 'description', query.description));
    }
    box.appendChild(
      actionRow([
        { label: 'Copy', onClick: () => post({ type: 'copySql', sql: query.sql }) },
        { label: 'Open in Editor', onClick: () => post({ type: 'openSql', sql: query.sql }) },
        {
          label: 'Add as Trusted SQL to Local File',
          onClick: () =>
            post({ type: 'addTrustedSql', question: question || query.sqlTitle || 'Genie answer', sql: query.sql }),
        },
      ]),
    );
    return box;
  }

  function resultTable(query) {
    const block = el('div', 'table-block');
    const wrap = el('div', 'table-wrap');
    const table = document.createElement('table');
    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const column of query.columns) {
      const cell = document.createElement('th');
      cell.textContent = column.name;
      if (column.numeric) {
        cell.className = 'numeric';
      }
      headRow.appendChild(cell);
    }
    head.appendChild(headRow);
    table.appendChild(head);
    const body = document.createElement('tbody');
    for (const row of query.rows) {
      const tr = document.createElement('tr');
      for (let index = 0; index < query.columns.length; index++) {
        const column = query.columns[index];
        const value = row[index];
        const cell = document.createElement('td');
        cell.textContent = value === null || value === undefined ? '' : String(value);
        if (column.numeric) {
          cell.className = 'numeric';
        }
        tr.appendChild(cell);
      }
      body.appendChild(tr);
    }
    table.appendChild(body);
    wrap.appendChild(table);
    block.appendChild(wrap);
    const total = query.totalRows === undefined ? query.rows.length : query.totalRows;
    const note = query.truncated
      ? `Showing the first ${query.rows.length} of ${total} rows.`
      : `${query.rows.length} row${query.rows.length === 1 ? '' : 's'}.`;
    block.appendChild(el('p', 'table-note', note));
    return block;
  }

  function suggestedChips(questions) {
    const wrap = el('div', 'chips');
    for (const question of questions) {
      const chip = button(question, 'chip', () => {
        post({ type: 'ask', text: question });
        composer.value = '';
      });
      wrap.appendChild(chip);
    }
    return wrap;
  }

  function feedbackRow(turn) {
    const row = el('div', 'feedback');
    row.appendChild(el('span', 'feedback-label', 'Was this helpful?'));
    const ratings = [
      { rating: 'POSITIVE', label: '👍' },
      { rating: 'NEGATIVE', label: '👎' },
    ];
    for (const item of ratings) {
      const active = turn.feedback === item.rating;
      const control = button(item.label, active ? 'feedback-button active' : 'feedback-button secondary', () => {
        turn.feedback = item.rating;
        save();
        renderTranscript();
        post({ type: 'feedback', messageId: turn.messageId, rating: item.rating });
      });
      control.setAttribute('aria-pressed', active ? 'true' : 'false');
      control.title = item.rating === 'POSITIVE' ? 'Good answer' : 'Bad answer';
      row.appendChild(control);
    }
    return row;
  }

  function renderTurn(turn, question) {
    const wrap = el('div', 'turn');
    for (const text of turn.texts || []) {
      renderRichText(wrap, text);
    }
    for (const clarifying of turn.followUpQuestions || []) {
      wrap.appendChild(el('p', 'clarifying', clarifying));
    }
    if (turn.error) {
      wrap.appendChild(errorBox(turn.error.message, turn.error.type));
    }
    const queries = Array.isArray(turn.queries) ? turn.queries : [];
    queries.forEach((query, index) => {
      const section = el('div', 'query-block');
      if (query.sql) {
        section.appendChild(sqlBlock(query, question, index, queries.length));
      }
      if (query.columns && query.columns.length > 0) {
        section.appendChild(resultTable(query));
      } else if (query.queryExpired) {
        const box = el('div', 'notice');
        box.appendChild(el('span', null, 'The query result expired.'));
        box.appendChild(
          button('Re-run query', 'secondary', () => post({ type: 'rerunQuery', queryIndex: index })),
        );
        section.appendChild(box);
      } else if (query.queryError) {
        section.appendChild(errorBox(query.queryError));
      }
      if (section.childNodes.length > 0) {
        wrap.appendChild(section);
      }
    });
    if ((turn.texts || []).length === 0 && queries.length === 0 && !turn.error) {
      wrap.appendChild(el('p', 'notice', 'Genie returned no answer text.'));
    }
    if (turn.suggestedQuestions && turn.suggestedQuestions.length > 0) {
      wrap.appendChild(el('p', 'suggestions-label', 'Suggested follow-ups'));
      wrap.appendChild(suggestedChips(turn.suggestedQuestions));
    }
    if (turn.messageId) {
      wrap.appendChild(feedbackRow(turn));
    }
    return wrap;
  }

  function renderTranscript() {
    const force = transcriptEl.scrollTop + transcriptEl.clientHeight >= transcriptEl.scrollHeight - 10;
    transcriptEl.replaceChildren();
    if (state.transcript.length === 0) {
      const empty = el('div', 'empty');
      empty.appendChild(el('p', null, 'Ask a question about this space. Enter sends, Shift+Enter adds a line.'));
      empty.appendChild(el('p', 'empty-hint', 'Data and instructions are shown in the Workspaces view.'));
      transcriptEl.appendChild(empty);
    }
    let lastQuestion = '';
    for (const entry of state.transcript) {
      if (entry.kind === 'user') {
        lastQuestion = entry.text;
        const row = el('div', 'message user');
        row.appendChild(el('div', 'bubble', entry.text));
        transcriptEl.appendChild(row);
      } else if (entry.kind === 'assistant') {
        const row = el('div', 'message assistant');
        row.appendChild(renderTurn(entry.turn, lastQuestion));
        transcriptEl.appendChild(row);
      } else if (entry.kind === 'error') {
        transcriptEl.appendChild(errorBox(entry.message, entry.errorType));
      }
    }
    scrollToEndIfNeeded(force);
  }

  function setBusy(next) {
    busy = next;
    sendButton.textContent = next ? 'Cancel' : 'Send';
    sendButton.dataset.busy = next ? 'true' : 'false';
    if (next) {
      statusEl.textContent = 'Sending…';
    } else {
      statusEl.textContent = '';
    }
  }

  function send() {
    if (busy) {
      post({ type: 'cancel' });
      return;
    }
    const text = composer.value.trim();
    if (!text) {
      return;
    }
    composer.value = '';
    post({ type: 'ask', text: text });
  }

  // ---------------------------------------------------------------- messages

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || typeof message.type !== 'string') {
      return;
    }
    switch (message.type) {
      case 'init':
        titleEl.textContent = message.spaceTitle || 'Genie';
        document.title = `Genie: ${message.spaceTitle || ''}`.trim();
        metaEl.textContent = [message.profile, message.host, message.localFile].filter(Boolean).join(' · ');
        break;
      case 'user':
        state.transcript.push({ kind: 'user', text: message.text });
        save();
        renderTranscript();
        break;
      case 'status':
        statusEl.textContent = message.label || message.status || '';
        break;
      case 'busy':
        setBusy(Boolean(message.busy));
        break;
      case 'assistant':
        state.transcript.push({ kind: 'assistant', turn: message.turn });
        statusEl.textContent = '';
        save();
        renderTranscript();
        break;
      case 'queryResult': {
        for (const entry of state.transcript) {
          if (entry.kind === 'assistant' && entry.turn.messageId === message.messageId) {
            const query = (entry.turn.queries || [])[message.queryIndex];
            if (query) {
              query.columns = message.result.columns;
              query.rows = message.result.rows;
              query.totalRows = message.result.totalRows;
              query.truncated = message.result.truncated;
              query.queryExpired = false;
              query.queryError = undefined;
            }
          }
        }
        statusEl.textContent = '';
        save();
        renderTranscript();
        break;
      }
      case 'error':
        state.transcript.push({ kind: 'error', message: message.message, errorType: message.errorType });
        statusEl.textContent = '';
        save();
        renderTranscript();
        break;
      case 'reset':
        state.transcript.length = 0;
        statusEl.textContent = '';
        save();
        renderTranscript();
        break;
      default:
        break;
    }
  });

  sendButton.addEventListener('click', send);
  composer.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });
  newButton.addEventListener('click', () => post({ type: 'newConversation' }));
  exportButton.addEventListener('click', () => post({ type: 'export' }));

  renderTranscript();
  post({ type: 'ready' });
})();
