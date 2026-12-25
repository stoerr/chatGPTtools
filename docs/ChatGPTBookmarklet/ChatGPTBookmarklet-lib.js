/** The parts of the library that are helpers, rarely changed for a UI change. */
(function (window) {
    window.hpsChatGPTBookmarklet = window.hpsChatGPTBookmarklet || {};

    let recorder;
    let audioStream;
    let timeoutCall;
    let isRecording = false;
    let isStoppingRecording = false;

    /** Splits the message into words and replaces the middle 20% of the words by " ... [message truncated] ... " */
    function shortenMessage(message) {
        const words = message.split(/\b/);
        const start = Math.floor(words.length * 0.4) - 5;
        const end = Math.floor(words.length * 0.6) + 5;
        let result = words.slice(0, start).join('') + '\n... [message truncated] ...\n' + words.slice(end).join('');
        return result;
    }

    /** Escapes text so it is safe to insert into HTML. */
    function escapeHtml(text) {
        return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    /**
     * Turns inline markdown (bold, italic, strikethrough, inline code, links) into HTML.
     * The input is escaped first so it can only ever produce safe HTML from the markdown syntax itself.
     * Links are extracted into placeholders so that URL characters (like underscores) cannot be mangled
     * by the later bold/italic processing.
     */
    function renderInline(text) {
        text = escapeHtml(text);
        const links = [];
        // links [text](url) - extract first so URLs aren't mangled by later inline rules
        text = text.replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
            function (match, label, url) {
                // only allow safe URL schemes
                if (!/^(https?:|mailto:|#|\/)/.test(url)) {
                    return match;
                }
                const placeholder = '\u0000LINK' + links.length + '\u0000';
                links.push('<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>');
                return placeholder;
            });
        // inline code `code` - protect from bold/italic markup inside
        text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
        // bold **text** and __text__
        text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
            .replace(/__([^_]+)__/g, '<strong>$1</strong>');
        // italic *text* and _text_ (not bold, no surrounding letters)
        text = text.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
            .replace(/(^|[^_])_([^_\s][^_]*)_/g, '$1<em>$2</em>');
        // strikethrough ~~text~~
        text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
        // restore the extracted links
        text = text.replace(/\u0000LINK(\d+)\u0000/g, function (match, index) {
            return links[parseInt(index, 10)];
        });
        return text;
    }

    /**
     * Converts a ChatGPT markdown answer into HTML for display. Content is escaped so only the
     * markdown syntax can produce tags (which are fixed and safe). Supports headings, lists,
     * blockquotes, fenced code blocks, inline code, bold/italic, links, horizontal rules and paragraphs.
     */
    function markdownToHtml(markdown) {
        const lines = markdown.replace(/\r\n/g, '\n').split('\n');
        const html = [];
        let i = 0;
        let inCodeBlock = false;
        let codeLang = '';
        let codeLines = [];
        const openLists = []; // stack of open list tags, e.g. ['<ul>', '<ol>']

        function closeCodeBlock() {
            if (inCodeBlock) {
                html.push('<div class="hps-chatgpt-code-block"><button type="button" class="hps-chatgpt-code-copy" title="Copy code" aria-label="Copy code">&#x1F4CB;&#xFE0E;</button><pre><code>' + escapeHtml(codeLines.join('\n')) + '</code></pre></div>');
                codeLines = [];
                inCodeBlock = false;
            }
        }

        function closeLists() {
            while (openLists.length > 0) {
                html.push(openLists.pop().replace('<', '</'));
            }
        }

        /** Closes all open lists and opens a new list of the given tag. */
        function switchToLists(tag) {
            if (openLists.length === 1 && openLists[0] === tag) {
                return;
            }
            closeLists();
            html.push(tag);
            openLists.push(tag);
        }

        function flushParagraph(lines) {
            if (lines.length > 0) {
                html.push('<p>' + lines.map(renderInline).join('<br>') + '</p>');
                lines.length = 0;
            }
        }

        /**
         * Parses a pipe-separated table row into cells. Leading/trailing pipes are optional,
         * and each cell is stripped of surrounding whitespace.
         * @returns {Array<{text: string, align?: string}>}
         */
        function parseTableRow(line) {
            let trimmed = line.trim();
            if (trimmed.startsWith('|')) {
                trimmed = trimmed.slice(1);
            }
            if (trimmed.endsWith('|') && trimmed.lastIndexOf('|') > 0) {
                trimmed = trimmed.slice(0, -1);
            }
            return trimmed.split('|').map(cell => ({ text: cell.trim() }));
        }

        /** A table separator row consists of cells of dashes with optional colon alignment. */
        function hasTableSeparator(line) {
            if (line === undefined || !line.trim().startsWith('|')) {
                return false;
            }
            for (const cell of parseTableRow(line)) {
                if (!/^:?-{3,}:?$/.test(cell.text.replace(/\s+/g, ''))) {
                    return false;
                }
            }
            return true;
        }

        /** Whether a line is a table data row (same shape as a header row). */
        function isTableRow(line) {
            return parseTableRow(line).length > 0;
        }

        /** For a separator row, return the alignment of each column. */
        function separatorAlignments(line) {
            return parseTableRow(line).map(cell => {
                const c = cell.text.replace(/\s+/g, '');
                if (/^:.*:$/.test(c)) {
                    return 'center';
                }
                if (/^:/.test(c)) {
                    return 'left';
                }
                if (/:$/.test(c)) {
                    return 'right';
                }
                return '';
            });
        }

        let paragraphLines = [];

        while (i < lines.length) {
            let line = lines[i];

            if (inCodeBlock) {
                if (/^```/.test(line)) {
                    closeCodeBlock();
                    codeLang = '';
                } else {
                    codeLines.push(line);
                }
                i++;
                continue;
            }

            if (/^```/.test(line)) {
                const m = line.match(/^```\s*(\S*)/);
                codeLang = m ? m[1] : '';
                closeLists();
                flushParagraph(paragraphLines);
                inCodeBlock = true;
                i++;
                continue;
            }

            // horizontal rule
            if (/^(\s*)(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
                closeLists();
                flushParagraph(paragraphLines);
                html.push('<hr>');
                i++;
                continue;
            }

            const heading = line.match(/^(#{1,6})\s+(.*)$/);
            if (heading) {
                closeLists();
                flushParagraph(paragraphLines);
                const level = heading[1].length;
                html.push('<h' + level + '>' + renderInline(heading[2]) + '</h' + level + '>');
                i++;
                continue;
            }

            // blockquote
            if (/^>/.test(line)) {
                closeLists();
                flushParagraph(paragraphLines);
                let quote = [];
                while (i < lines.length && /^>/.test(lines[i])) {
                    quote.push(lines[i].replace(/^>\s?/, ''));
                    i++;
                }
                html.push('<blockquote>' + quote.map(renderInline).join('<br>') + '</blockquote>');
                continue;
            }

            // markdown table: consecutive pipe-separated lines with a separator row
            // of dashes/colons directly after the header row (all starting with |)
            if (line.trim().startsWith('|') && hasTableSeparator(lines[i + 1])) {
                closeLists();
                flushParagraph(paragraphLines);
                const tableRow = parseTableRow(line);
                const alignments = separatorAlignments(lines[i + 1]);
                const headerCells = tableRow.map((cell, idx) => {
                    const align = alignments[idx] || '';
                    return '<th' + (align ? ' style="text-align:' + align + ';"' : '') + '>' + renderInline(cell.text) + '</th>';
                }).join('');
                html.push('<table><thead><tr>' + headerCells + '</tr></thead><tbody>');
                i++; // skip header row
                i++; // skip separator row
                while (i < lines.length && lines[i].trim().startsWith('|') && isTableRow(lines[i])) {
                    const rowCells = parseTableRow(lines[i]);
                    const bodyCells = rowCells.map((cell, idx) => {
                        const align = alignments[idx] || '';
                        return '<td' + (align ? ' style="text-align:' + align + ';"' : '') + '>' + renderInline(cell.text) + '</td>';
                    }).join('');
                    html.push('<tr>' + bodyCells + '</tr>');
                    i++;
                }
                html.push('</tbody></table>');
                continue;
            }

            // bullet list
            const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
            if (bullet && !/^```/.test(line)) {
                flushParagraph(paragraphLines);
                switchToLists('<ul>');
                html.push('<li>' + renderInline(bullet[1]) + '</li>');
                i++;
                continue;
            }

            // numbered list
            const numbered = line.match(/^\s*(\d+)\.\s+(.*)$/);
            if (numbered) {
                flushParagraph(paragraphLines);
                switchToLists('<ol>');
                html.push('<li>' + renderInline(numbered[2]) + '</li>');
                i++;
                continue;
            }

            // close lists on blank line or non-list content
            if (/^\s*$/.test(line)) {
                closeLists();
                flushParagraph(paragraphLines);
                i++;
                continue;
            }

            // plain paragraph line - also close open lists if we hit non-list content directly
            if (openLists.length > 0 && !/^\s*[-*+]\s/.test(line) && !/^\s*\d+\.\s/.test(line)) {
                closeLists();
            }
            paragraphLines.push(line);
            i++;
        }

        closeCodeBlock();
        closeLists();
        flushParagraph(paragraphLines);
        return html.join('\n');
    }

    var hpsChatGPTBookmarklet = {

        /** Converts ChatGPT markdown to HTML. Exposed so the impl can render transcript turns. */
        markdownToHtml: markdownToHtml,

        /**
         * Sends a request to the OpenAI Responses API (POST {baseUrl}/responses) and returns the answer text.
         *
         * The request is stateless (store: false). When the model runs a program (programmatic tool calling),
         * the response output is replayed in order until a final message item arrives. This bookmarklet has no
         * client-side functions, so a returned function_call is reported as an error.
         *
         * Retries up to 3 times on HTTP 429, waiting the time given in the API response.
         *
         * @param {Object[]} messages - Messages with 'role' and 'content' (string, or array of {type:'text'|'image_url'} parts).
         * @param {string} selectedModel - The model to use.
         * @param {number} maxTokens - Maximum output tokens (max_output_tokens).
         * @param {Object} options - {webSearch, codeInterpreter, programmatic: boolean; verbosity: 'low'|'medium'|'high'|''}.
         * @returns {Promise<string>} A promise that resolves to the text of the final assistant message.
         * @throws Will throw an error if the API limit is exceeded without a specified retry time or if there is a problem fetching data from the API.
         */
        sendChatGPTRequest: async function (messages, selectedModel = 'chat-latest', maxTokens = 500, options = {}) {
            // Use backend config if available
            const backend = window.hpsChatGPTBookmarklet && window.hpsChatGPTBookmarklet.getSelectedBackend
                ? window.hpsChatGPTBookmarklet.getSelectedBackend()
                : {
                    baseUrl: "https://api.openai.com/v1",
                    headers: [{ name: "Authorization", value: `Bearer ${this.apikey}` }]
                };
            const headers = {
                'Content-Type': 'application/json',
            };
            if (backend.headers) {
                backend.headers.forEach(h => headers[h.name] = h.value);
            }
            const url = backend.baseUrl + "/responses";
            const { instructions, input } = this.toResponsesInput(messages);
            const tools = this.buildResponseTools(options);
            const conversation = input;

            for (let turn = 0; turn < 10; turn++) {
                const body = {
                    model: selectedModel,
                    input: conversation,
                    store: false,
                    truncation: 'auto',
                    max_output_tokens: maxTokens,
                };
                if (instructions) body.instructions = instructions;
                if (tools.length) body.tools = tools;
                if (options.verbosity) body.text = { verbosity: options.verbosity };
                if (this.isReasoningModel(selectedModel)) body.reasoning = { summary: 'concise' };

                const data = options.onText
                    ? await this.streamResponse(url, { method: 'POST', headers: headers, body: JSON.stringify({ ...body, stream: true }) }, options.onText)
                    : await this.postWithRetry(url, { method: 'POST', headers: headers, body: JSON.stringify(body) });
                const output = data.output || [];
                const call = output.find(item => item.type === 'function_call');
                if (call) {
                    throw new Error('ChatGPT requested the function "' + call.name + '", which this bookmarklet does not provide.');
                }
                if (output.some(item => item.type === 'message')) {
                    return this.extractResponseText(data);
                }
                if (data.status !== 'completed') {
                    throw new Error('ChatGPT response incomplete: ' + ((data.incomplete_details && data.incomplete_details.reason) || data.status));
                }
                // Program turn without a final message: replay all output items in order and continue.
                conversation.push(...output);
            }
            throw new Error('ChatGPT response has no final message after 10 turns.');
        },

        /** POST a JSON request, retrying on HTTP 429 as directed by the API response. Returns the parsed JSON body. */
        postWithRetry: async function (url, requestOptions) {
            const response = await this.fetchWithRetry(url, requestOptions);
            return response.json();
        },

        /**
         * Streams a Responses API request (stream: true). Calls onText with the accumulated output text on each delta
         * and resolves to the final response object.
         */
        streamResponse: async function (url, requestOptions, onText) {
            const response = await this.fetchWithRetry(url, requestOptions);
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let text = '';
            let finalResponse = null;
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();
                for (const line of lines) {
                    if (!line.startsWith('data:')) continue;
                    const payload = line.slice(5).trim();
                    if (!payload || payload === '[DONE]') continue;
                    const event = JSON.parse(payload);
                    if (event.type === 'response.output_text.delta') {
                        text += event.delta;
                        onText(text);
                    } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
                        finalResponse = event.response;
                    } else if (event.type === 'response.failed') {
                        throw new Error('ChatGPT response failed: ' + ((event.response && event.response.error && event.response.error.message) || 'unknown error'));
                    } else if (event.type === 'error') {
                        throw new Error('ChatGPT stream error: ' + (event.message || 'unknown error'));
                    }
                }
            }
            if (!finalResponse) {
                throw new Error('ChatGPT stream ended without a final response.');
            }
            return finalResponse;
        },

        /** fetch with the HTTP 429 retry loop; throws on any other non-OK status and returns the ok Response. */
        fetchWithRetry: async function (url, requestOptions) {
            let retries = 0;
            let response;
            while (true) {
                response = await fetch(url, requestOptions);
                if (response.status !== 429) break;
                const retryAfterText = await response.text();
                const retryAfterMatch = retryAfterText.match(/Please try again in (\d+)s\./);
                if (!retryAfterMatch) {
                    throw new Error('API limit exceeded, but retry time not found in ' + retryAfterText);
                }
                if (retries >= 2) {
                    throw new Error('Problem fetching data from ChatGPT API: 429 ' + response.statusText + ' ' + retryAfterText, {cause: retryAfterText});
                }
                await new Promise(resolve => setTimeout(resolve, (parseInt(retryAfterMatch[1], 10) + 1) * 1000));
                retries++;
            }
            if (!response.ok) {
                const responseText = await response.text();
                throw new Error('Problem fetching data from ChatGPT API: ' + response.status + ' ' + response.statusText + ' ' + responseText, {cause: responseText});
            }
            return response;
        },

        /** Converts chat messages to Responses API input. System messages become instructions. */
        toResponsesInput: function (messages) {
            const instructions = [];
            const input = [];
            const textOf = content => typeof content === 'string'
                ? content
                : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
            messages.forEach(message => {
                if (message.role === 'system') {
                    instructions.push(textOf(message.content));
                } else if (typeof message.content === 'string' || message.role === 'assistant') {
                    input.push({ role: message.role, content: textOf(message.content) });
                } else {
                    input.push({
                        role: message.role,
                        content: message.content.map(part => part.type === 'image_url'
                            ? { type: 'input_image', image_url: part.image_url.url, detail: 'auto' }
                            : { type: 'input_text', text: part.text })
                    });
                }
            });
            return { instructions: instructions.join('\n\n'), input: input };
        },

        /**
         * Hosted tools for the request. Programmatic tool calling needs an eligible tool; here that is the
         * code interpreter, so the programmatic tool is only added together with it.
         */
        buildResponseTools: function (options = {}) {
            const tools = [];
            if (options.webSearch) tools.push({ type: 'web_search' });
            if (options.codeInterpreter) {
                const tool = { type: 'code_interpreter', container: { type: 'auto' } };
                if (options.programmatic) {
                    tool.allowed_callers = ['direct', 'programmatic'];
                    tools.push(tool, { type: 'programmatic_tool_calling' });
                } else {
                    tools.push(tool);
                }
            }
            return tools;
        },

        /** Reasoning models (o-series, gpt-5 and later, not chat variants) accept the reasoning summary option. */
        isReasoningModel: function (model) {
            return /^(o[0-9]|gpt-[5-9])/.test(model) && !/chat/.test(model);
        },

        /** Concatenates the output_text parts of the final message; falls back to refusal text. */
        extractResponseText: function (data) {
            const texts = [];
            const refusals = [];
            (data.output || []).forEach(item => {
                if (item.type !== 'message') return;
                (item.content || []).forEach(part => {
                    if (part.type === 'output_text') texts.push(part.text);
                    else if (part.type === 'refusal') refusals.push(part.refusal);
                });
            });
            return texts.join('') || refusals.join('');
        },

        /**
         * Sends a chat request to the OpenAI ChatGPT API and retrieves the response, clipping the largest part if
         * the limits of the model are exceeded.
         *
         * The method will automatically retry the request up to 3 times if the API rate limit has been exceeded,
         * waiting the required amount of time as specified in the API response.
         *
         * It the token limit is exceeded, the implementation will shorten the longest message by 10% until the limit
         * is no longer exceeded.
         *
         * @param {Object[]} messages - The array of message objects to be sent to the ChatGPT API. Each object should have 'role' and 'content' properties.
         * @param {function} isClippedCallback - A callback function (boolean argument) that will be used to indicate whether the message was clipped.
         * @param {string} selectedModel - The name of the model to use for the request.
         * @param {number} maxTokens - The maximum number of tokens to generate.
         * @returns {Promise<string>} A promise that resolves to the content of the response message from the API.
         * @throws Will throw an error if the API limit is exceeded without a specified retry time or if there is a problem fetching data from the API.
         */
        sendChatGPTRequestWithClipping(messages, isClippedCallback, selectedModel = 'chat-latest', maxTokens = 5000, options = {}) {
            const messageLengths = messages.map(message => message.content.length);
            const longestMessageIndex = messageLengths.indexOf(Math.max(...messageLengths));
            const longestMessage = messages[longestMessageIndex];
            var numberOfTriesLeft = 10;
            isClippedCallback(false);

            const sendRequest = async () => {
                try {
                    return await this.sendChatGPTRequest(messages, selectedModel, maxTokens, options);
                } catch (e) {
                    if (e.cause && e.cause.includes && e.cause.includes('Please reduce the length') &&
                        e.cause.includes('maximum context length') && numberOfTriesLeft > 0) {
                        isClippedCallback(true);
                        numberOfTriesLeft--;
                        longestMessage.content = shortenMessage(longestMessage.content);
                        return await sendRequest();
                    } else {
                        throw e;
                    }
                }
            };

            return sendRequest();
        },

        /**
         * Renders the given markdown text and displays it in the answer field. Links are made to open
         * in a new tab. Use this instead of setting answerfield.innerText to get proper markdown display.
         * The raw markdown is kept in this.lastAnswer so history can restore it without losing formatting.
         * @param {string} text - The markdown answer or plain text from ChatGPT.
         */
        setAnswer: function (text) {
            this.lastAnswer = text;
            this.answerfield.innerHTML = markdownToHtml(text);
            this.fitAnswerFont();
        },

        /** Start recording */
        async startRecording() {
            if (!isRecording && !isStoppingRecording) {
                isRecording = true;
                console.log('Recording...');
                audioStream = await navigator.mediaDevices.getUserMedia({audio: true});
                const audioContext = new AudioContext();
                const input = audioContext.createMediaStreamSource(audioStream);
                recorder = new Recorder(input, {numChannels: 1});
                recorder.record();
                timeoutCall = setTimeout(this.stopRecording, 300000); // Stop recording after 5 minutes
            }
        },

        /** Stop recording and handle audio */
        async stopRecording(textarea, dictateButton, language) {
            if (!isRecording || isStoppingRecording) return;
            isStoppingRecording = true;
            console.log('Stopping recording');
            dictateButton.disabled = true;
            recorder.stop();
            clearTimeout(timeoutCall);
            audioStream.getTracks().forEach(track => track.stop());
            recorder.exportWAV(async (blob) => {
                const formData = new FormData();
                formData.append('file', blob);
                formData.append('model', 'gpt-transcribe');
                if (language) {
                    formData.append('language', language);
                }
                // Optionally append the prompt
                const promptText = textarea.value.substring(0, textarea.selectionStart);
                formData.append('prompt', promptText);

                try {
                    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${this.apikey}`
                        },
                        body: formData
                    });
                    const data = await response.json();
                    if (response.ok) {
                        // Insert transcription at current cursor position
                        const cursorPosition = textarea.selectionStart;
                        const textBefore = textarea.value.substring(0, cursorPosition);
                        const textAfter = textarea.value.substring(cursorPosition);
                        textarea.value = `${textBefore}${/\s$/.test(textBefore) ? '' : ' '}${data.text}${/^\s/.test(textAfter) ? '' : ' '}${textAfter}`;
                        // set the cursor position just after the inserted text . Observe the possibly inserted space after textBefore, and before textAfter
                        textarea.selectionStart = cursorPosition + (/\s$/.test(textBefore) ? 0 : 1) + data.text.length + (/^\s/.test(textAfter) ? 0 : 1);
                        textarea.selectionEnd = textarea.selectionStart;
                    } else {
                        throw new Error(data.error);
                    }
                } catch (error) {
                    alert(`Error: ${error.message}`);
                } finally {
                    dictateButton.disabled = false;
                    recorder = null;
                    isRecording = false;
                    isStoppingRecording = false;
                }
            });
        }

    };

    Object.assign(window.hpsChatGPTBookmarklet, hpsChatGPTBookmarklet);
})(window);
