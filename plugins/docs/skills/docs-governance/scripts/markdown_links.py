"""Small Markdown link parser used by the documentation-governance audit."""

from __future__ import annotations

import re
from bisect import bisect_left, bisect_right
from collections.abc import Callable
from urllib.parse import unquote

INLINE_LINK_START_RE = re.compile(r"\[[^\]\n]*\]\(")
# -- nesting markdown-it (and cmark) accept in a destination; deeper is no link --
MAX_DESTINATION_PAREN_DEPTH = 32
# -- a list item marker (bullet, or ordered with up to nine digits) and what follows it:
#    whitespace, or nothing (an empty item) --
LIST_MARKER_RE = re.compile(r"(?P<marker>[-*+]|(?P<number>[0-9]{1,9})[.)])(?=[\t ]|\r?$)")
THEMATIC_BREAK_RE = re.compile(
    r"(?:(?:\*[\t ]*){3,}|(?:-[\t ]*){3,}|(?:_[\t ]*){3,})\r?$"
)
SETEXT_EQUALS_RE = re.compile(r"=+[\t ]*\r?$")
SETEXT_UNDERLINE_RE = re.compile(r"(?:=+|-+)[\t ]*\r?$")
# -- columns of indentation that make a line, outside a paragraph, an indented code line --
CODE_INDENT = 4
# -- a fence that opens fenced code (a backtick fence's info string holds no backtick), and one
#    that may close it --
FENCE_OPEN_RE = re.compile(r"`{3,}(?=[^`]*$)|~{3,}")
FENCE_CLOSE_RE = re.compile(r"(`{3,}|~{3,})[\t ]*\r?$")
# -- the label of a reference definition, and the destination and title after it --
DEFINITION_LABEL_RE = re.compile(r"\[[^\]\n]+\]:[\t ]*")
DEFINITION_TAIL_RE = re.compile(
    r"""(?x)
    (?:<[^>\n]+>|[^\t\ \n]+)
    (?:[\t\ ]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\([^()]*\)))?
    [\t\ ]*$
    """
)
LEADING_WHITESPACE_RE = re.compile(r"[\t ]*")
BACKTICK_RUN_RE = re.compile(r"`+")
ATX_HEADING_RE = re.compile(r"#{1,6}(?:[\t ]|\r?$)")
# -- how `_read_blocks` reads a line that is not paragraph or container text --
CODE_LINE = -1
FENCED_LINE = -2
HTML_LINE = -3
# -- markdown-it's HTML block starts: the pattern that opens one, the pattern of its last line
#    (None: it ends before a blank line), and whether it may interrupt a paragraph --
_HTML_BLOCK_NAMES = (
    "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|"
    "details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|"
    "h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|"
    "noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|"
    "thead|title|tr|track|ul"
)
_HTML_ATTRIBUTE = (
    r"""(?:\s+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:\s*=\s*(?:[^"'=<>`\x00-\x20]+|'[^']*'|"[^"]*"))?)"""
)
HTML_BLOCK_SEQUENCES: tuple[tuple[re.Pattern[str], re.Pattern[str] | None, bool], ...] = (
    (
        re.compile(r"<(?:script|pre|style|textarea)(?=\s|>|$)", re.IGNORECASE),
        re.compile(r"</(?:script|pre|style|textarea)>", re.IGNORECASE),
        True,
    ),
    (re.compile(r"<!--"), re.compile(r"-->"), True),
    (re.compile(r"<\?"), re.compile(r"\?>"), True),
    (re.compile(r"<![A-Z]"), re.compile(r">"), True),
    (re.compile(r"<!\[CDATA\["), re.compile(r"\]\]>"), True),
    (
        re.compile(r"</?(?:" + _HTML_BLOCK_NAMES + r")(?=\s|/?>|$)", re.IGNORECASE),
        None,
        True,
    ),
    (
        re.compile(
            r"(?:<[A-Za-z][A-Za-z0-9\-]*" + _HTML_ATTRIBUTE + r"*\s*/?>"
            r"|</[A-Za-z][A-Za-z0-9\-]*\s*>)\s*$"
        ),
        None,
        False,
    ),
)
# -- the text of a line, after its container markers and up to three columns of indentation,
#    that interrupts a paragraph (ATX heading, list item that may interrupt one, thematic
#    break or setext underline) --
PARAGRAPH_INTERRUPT_RE = re.compile(
    r"""(?x)
        \#{1,6}(?:[\t\ \r]|$)
      | [-*+][\t\ ]+\S
      | 1[.)][\t\ ]+\S
      | (?:(?:\*[\t\ ]*){3,}|(?:-[\t\ ]*){3,}|(?:_[\t\ ]*){3,}|=+[\t\ ]*)\r?$
    """
)
REFERENCE_DEFINITION_RE = re.compile(
    r"""(?mx)
    ^(?P<indent>[\t\ ]*)\[(?P<label>[^\]\n]+)\]:[\t\ ]*
    (?:\r?\n[\t\ ]*)?
    (?P<target><[^>\n]+>|[^\t\ \n]+)
    (?:[\t\ ]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\([^()]*\)))?
    [\t\ ]*$
    """
)
REFERENCE_USAGE_RE = re.compile(
    r"(?<![\\])(?:\\\\)*\[(?P<text>[^\]\n]+)\](?:\[(?P<label>[^\]\n]*)\])?"
)
EXTERNAL_URI_RE = re.compile(
    r"^(?:[A-Za-z][A-Za-z0-9+.-]*://|(?:data|doi|geo|irc|magnet|mailto|news|sms|tel|urn):)",
    re.IGNORECASE,
)


def without_fenced_code(text: str) -> str:
    """The text with every fence line and fenced line emptied, line endings kept.

    Fences are read in the block quotes and list items that hold them, and not inside an
    HTML block (see `_read_blocks`).
    """
    lines, layout, _, _ = _read_blocks(text)
    return "\n".join("" if kind == FENCED_LINE else line for line, kind in zip(lines, layout))


def _is_escaped(text: str, index: int) -> bool:
    backslashes = 0
    while index - backslashes > 0 and text[index - backslashes - 1] == "\\":
        backslashes += 1
    return backslashes % 2 == 1


def _html_comment_end(text: str, start: int, closing: int, limit: int | None = None) -> int:
    """Where the comment that opens at `start` and closes at `closing` ends, or -1 if it is text.

    One whose `<!--` starts a line at column 0, after a blank line or at the start of the text,
    opens a top-level HTML block. No list item or block quote holds that block, so only its closer
    ends it: it may span lines and takes the rest of the line that holds the closer. Any other
    comment is hidden only when it closes on the line it opens on, which it cannot leave. Across
    lines it stays text, so a container that ends before its closer does not hide the links that
    follow; given `limit`, the end of the paragraph it opens in, it is hidden when it closes
    within that paragraph, as markdown-it reads inline HTML.
    """
    if start == 0 or text[start - 1] == "\n":
        previous_line = text[text.rfind("\n", 0, start - 1) + 1 : start - 1] if start else ""
        if not previous_line.strip():
            newline = text.find("\n", closing + 3)
            return len(text) if newline == -1 else newline
    if limit is not None:
        return closing + 3 if closing + 3 <= limit else -1
    return -1 if text.find("\n", start, closing) != -1 else closing + 3


def _paragraph_end(paragraph_ends: list[int] | None, position: int) -> int | None:
    """The end of the paragraph `position` is in: the next of `paragraph_ends`, past the text
    when none is next (the text ends it), or None without them."""
    if paragraph_ends is None:
        return None
    boundary = bisect_left(paragraph_ends, position)
    return paragraph_ends[boundary] if boundary < len(paragraph_ends) else 1 << 62


def without_inline_code_and_html_comments(
    text: str, paragraph_ends: list[int] | None = None
) -> str:
    """Blank out inline code spans and HTML comments, whichever opens first.

    With `paragraph_ends` (the sorted offsets where paragraphs end), a code span closes in
    the paragraph it opens in, as inline content is read per block.

    A comment runs from `<!--` to the first `-->` after it (`<!-->` and `<!--->` included), within
    the limits that `_html_comment_end` sets. It becomes an opaque run of NUL characters, so a
    link or a reference definition cannot continue through it, as none can through raw HTML. An
    escaped `\\<!--`, or an opener with no closer, stays literal text, as in CommonMark.
    """
    output: list[str] = []
    cursor = 0
    # -- where the backtick runs of each length start, listed at the first backtick --
    runs: dict[int, list[int]] | None = None
    # -- the first closer after an opener, kept while it is still ahead --
    closing = -1
    comments_can_close = True
    while cursor < len(text):
        if (
            comments_can_close
            and text.startswith("<!--", cursor)
            and not _is_escaped(text, cursor)
        ):
            if closing < cursor + 2:
                closing = text.find("-->", cursor + 2)
            end = -1
            if closing != -1:
                limit = _paragraph_end(paragraph_ends, cursor)
                end = _html_comment_end(text, cursor, closing, limit)
            if end != -1:
                output.extend(
                    "\n" if character == "\n" else "\0"
                    for character in text[cursor:end]
                )
                cursor = end
                continue
            # -- no closer here means none for any later opener either --
            comments_can_close = closing != -1
        if text[cursor] != "`":
            output.append(text[cursor])
            cursor += 1
            continue
        end_of_marker = cursor
        while end_of_marker < len(text) and text[end_of_marker] == "`":
            end_of_marker += 1
        marker = text[cursor:end_of_marker]
        limit = _paragraph_end(paragraph_ends, end_of_marker)
        if limit is None:
            limit = len(text)
        # -- a span closes at the next backtick run of the same length, not inside a longer
        #    one: the runs of each length are listed once, so no opener rescans the text --
        if runs is None:
            runs = {}
            for run in BACKTICK_RUN_RE.finditer(text):
                runs.setdefault(run.end() - run.start(), []).append(run.start())
        same_length = runs.get(len(marker), [])
        following = bisect_right(same_length, cursor)
        closing = -1
        if following < len(same_length) and same_length[following] < limit:
            closing = same_length[following]
        if closing == -1:
            output.append(marker)
            cursor = end_of_marker
            continue
        output.extend(
            "\n" if character == "\n" else " "
            for character in text[cursor : closing + len(marker)]
        )
        cursor = closing + len(marker)
    return "".join(output)


def _scan_link_tail(text: str, start: int, limit: int) -> tuple[int, int, bool, bool]:
    """Scan the tail of an inline link that opens at `start` ("[...](" is behind it).

    The one reading of CommonMark's link tail, used for finding links and for telling a
    title apart from the destination: destination, optional title, ")". Returns
    `(closing, destination_end, saw_closing, exhausted)`: `closing` is the index of the ")"
    that ends the link, or -1 when the text up to `limit` holds no link here;
    `destination_end` is where the destination ends; `saw_closing` says whether a ")" was
    passed at all; `exhausted` that the scan reached `limit` instead of stopping early.

    "<...>" is a whole destination: one line, no unescaped "<" or ">" inside. Any other
    destination holds no whitespace and only balanced parentheses (at most
    MAX_DESTINATION_PAREN_DEPTH deep), and a backslash in it takes the next character
    with it, a line ending included, as markdown-it reads it (before a space it ends the
    destination where nothing may follow). Whitespace ends the destination; after it only
    a title ("...", '...' or (...)) and then ")" may follow. A title may hold line
    endings and escaped characters; a parenthesised one holds no unescaped "(". A line
    ending may stand only in a whitespace gap (after "(", between destination and title,
    between title and ")"), at most one per gap, or inside a title. The scan stops where
    the tail cannot go on, so it is linear and a candidate that is no link leaves the
    links inside it to their own scan.
    """
    saw_closing = False
    scan_from = start
    angle_destination = start < limit and text[start] == "<"
    if angle_destination:
        closing_bracket = _angle_destination_end(text, start, limit)
        if closing_bracket == -1:
            return -1, start, saw_closing, False
        scan_from = closing_bracket + 1
    destination_end = scan_from
    depth = 0
    quote: str | None = None
    escaped = False
    gap_has_line_ending = False
    destination_started = angle_destination
    destination_ended = False
    title_closed = False
    for end in range(scan_from, limit):
        character = text[end]
        if quote is not None:
            if character == ")":
                # -- a later candidate may still close on it --
                saw_closing = True
            if escaped:
                escaped = False
            elif character == "\\":
                escaped = True
            elif character == quote:
                quote = None
                title_closed = True
            elif quote == ")" and character == "(":
                return -1, destination_end, saw_closing, False
            continue
        if escaped:
            if character == " ":
                return -1, destination_end, saw_closing, False
            escaped = False
            continue
        if character.isspace():
            if character == "\n":
                if gap_has_line_ending:
                    return -1, destination_end, saw_closing, False
                gap_has_line_ending = True
            if destination_started and not destination_ended:
                if depth:
                    # -- a destination with an unclosed "(" is no destination --
                    return -1, destination_end, saw_closing, False
                destination_ended = True
                destination_end = end
            continue
        gap_has_line_ending = False
        if destination_ended:
            if character == ")":
                return end, destination_end, True, False
            if character in {"'", '"', "("} and not title_closed and text[end - 1].isspace():
                quote = ")" if character == "(" else character
                continue
            return -1, destination_end, saw_closing, False
        if angle_destination and character != ")":
            # -- only whitespace or ")" may follow "<...>" --
            return -1, destination_end, saw_closing, False
        destination_started = True
        if character == "\\":
            escaped = True
        elif character == "(":
            depth += 1
            if depth > MAX_DESTINATION_PAREN_DEPTH:
                return -1, destination_end, saw_closing, False
        elif character == ")":
            saw_closing = True
            if depth == 0:
                return end, end, True, False
            depth -= 1
    return -1, destination_end, saw_closing, True


def _angle_destination_end(text: str, start: int, limit: int) -> int:
    """The index of the ">" that closes the "<" destination at `start`, or -1 if none does."""
    position = start + 1
    while position < limit:
        character = text[position]
        if character == "\\":
            position += 2
            continue
        if character == ">":
            return position
        if character in "<\n":
            return -1
        position += 1
    return -1


def _skip_indent(
    line: str, position: int, column: int, target: int, shift: int = 0
) -> tuple[int, int]:
    """Spaces and tabs from `position` while the column is below `target`.

    A tab runs to the next stop of 4, counted from `column + shift` as markdown-it counts it:
    columns are those of the innermost block quote on the line, and `shift` is how far that
    quote's own column 0 sits in from the column 0 it was measured against.
    """
    while position < len(line) and column < target:
        character = line[position]
        if character == " ":
            column += 1
        elif character == "\t":
            column += 4 - (column + shift) % 4
        else:
            break
        position += 1
    return position, column


def _after_quote_marker(
    line: str,
    position: int,
    column: int,
    base: int,
    shift: int,
    frame_shift: int,
    continuing: bool,
) -> tuple[int, int, int, int] | None:
    """Where the content starts after a ">" marker, or None if there is none.

    A new quote takes its ">" at up to three columns past `base`, where the content of what
    holds it starts; a quote that goes on in the line (`continuing`) takes it after any
    indentation, as markdown-it does. The indentation before ">" counts its tabs with
    `shift`, that of the whitespace being read; `frame_shift` is the innermost quote's
    shift. Returns the position after ">" and its optional space,
    the column there (0: a quote starts its own columns), and the quote's shifts as
    markdown-it keeps them (`bsCount`): the frame shift, the column after ">" and its space
    in the columns that held the ">", and the shift of the whitespace that follows on this
    line, which adds the frame shift the ">" was read with. A tab after ">" whose first
    column is the optional space stays unread, so the indentation after it counts the rest.
    """
    position, after = _skip_indent(
        line, position, column, (1 << 30) if continuing else base + CODE_INDENT, shift
    )
    if (not continuing and after - base >= CODE_INDENT) or not line.startswith(">", position):
        return None
    position += 1
    space = 0
    following = line[position] if position < len(line) else ""
    if following == " ":
        position, space = position + 1, 1
    elif following == "\t":
        space = 1
        if (frame_shift + after + 1) % 4 == 3:
            # -- the tab is one column wide: it is the optional space --
            position += 1
    quote_shift = after + 1 + space
    return position, 0, quote_shift, quote_shift + frame_shift


def _html_block_start(line: str, start: int) -> tuple[re.Pattern[str] | None, bool] | None:
    """The HTML block that opens at `start`: the pattern of its last line (None: it ends
    before a blank line) and whether it may interrupt a paragraph, or None if none opens."""
    if not line.startswith("<", start):
        return None
    for opening, closing, interrupts in HTML_BLOCK_SEQUENCES:
        if opening.match(line, start):
            return closing, interrupts
    return None


def _ends_lazily(
    line: str,
    offset: int,
    column: int,
    shift: int,
    containers: list[int | None],
    matched: int,
    quote_indices: list[int],
) -> bool:
    """Whether a line that leaves `containers[matched:]` ends them where it would else go on
    lazily (its text starts at `offset`, at `column` with tab `shift`).

    markdown-it reads it at each block quote it leaves (with none, in the paragraph) for a
    block start: a block quote, list item, thematic break, heading, fence or HTML block other
    than a lone tag. When the first container it leaves is a quote, that quote reads it with
    its indentation, which at four columns makes it code and starts nothing; there is no more
    to it unless it leaves another quote. A later quote, or any check past a list item it
    leaves, reads it without its indentation, save that a list item opens only if the line is
    indented less than four columns past the content of the list item around that list (as
    markdown-it's list rule has it), unless a later quote reads the line as lazy already.
    """
    following = bisect_left(quote_indices, matched)
    quotes_left = len(quote_indices) - following
    if containers[matched] is None and quotes_left < 2:
        return False
    start, indent = _skip_indent(line, offset, column, 1 << 30, shift)
    if (
        line.startswith(">", start)
        or THEMATIC_BREAK_RE.match(line, start)
        or ATX_HEADING_RE.match(line, start)
        or FENCE_OPEN_RE.match(line, start)
    ):
        return True
    if LIST_MARKER_RE.match(line, start):
        if quotes_left >= 2:
            return True
        # -- the list item the check is made in: the one before the first quote left, or
        #    the innermost --
        inner = quote_indices[following] - 1 if quotes_left else len(containers) - 1
        around = containers[inner - 1] if inner > 0 else None
        if indent - (around or 0) < CODE_INDENT:
            return True
    html = _html_block_start(line, start)
    return html is not None and html[1]


def _read_blocks(text: str) -> tuple[list[str], list[int], list[int], list[int]]:
    """Read the block structure: the lines, how to read each one, and where paragraphs end.

    Each line is read through the block quotes and list items that hold it, as markdown-it
    does: a quote goes on in a line that has its ">", a list item in a line indented at least
    to the item's content column, or in a blank one. What is left may open more of them
    (">", or a list marker followed by whitespace). So "- > a" opens a list item that holds
    a quote, and the next line "  > b" goes on in both. Tabs are counted as markdown-it counts
    them (see `_skip_indent`). A line that leaves a container without opening a block, while
    a paragraph is open, is a lazy continuation line of that paragraph.

    A fence (three or more backticks or tildes, up to three columns past its containers)
    opens fenced code in the containers that hold it, and an HTML block start (markdown-it's
    seven kinds: `<!--` to `-->`, a block tag name to a blank line, and so on) opens an HTML
    block there. Their lines run to the closing fence (same character, at least as long) or
    the block's end, or to the first line that does not go on in every one of those
    containers, which closes them and is read anew. Both interrupt a paragraph (an HTML
    block of a lone tag does not), and neither holds a container or a link.

    Returns the lines (split at "\\n"), per line how to read it, and the numbers of the lines
    before which a paragraph ends: one that does not go on with it opens a container, leaves
    one (not lazily), is blank, interrupts a paragraph (heading, thematic break, setext
    underline, fence, HTML block, a list item that may interrupt one) or is code. A line is
    read as `FENCED_LINE`, `HTML_LINE`, `CODE_LINE` (indented code: four columns past its
    containers outside a paragraph) or, for any other, the number of its leading characters
    that are container markers and the indentation they take. Last, the numbers of the lines
    that start a reference definition: one takes the place of a paragraph's first line (it
    cannot interrupt one), and the line after it opens a block anew.
    """
    lines = text.split("\n")
    layout: list[int] = []
    paragraph_ends: list[int] = []
    # -- open containers: None for a block quote, else a list item's content column --
    containers: list[int | None] = []
    # -- indices of the block quotes in `containers`, so a blank line skips the list items
    #    before the first one at once --
    quote_indices: list[int] = []
    in_paragraph = False
    # -- the open fence: its character and length, or None --
    fence_character: str | None = None
    fence_length = 0
    # -- the open HTML block and the pattern of its last line (None: a blank line ends it) --
    in_html = False
    html_closing: re.Pattern[str] | None = None
    # -- the lines that start a reference definition, and the last line that may start one
    #    whose destination is on the next line --
    definition_lines: list[int] = []
    pending_definition = -1
    last_number = len(lines) - 1
    for number, line in enumerate(lines):
        # -- the empty rest after a final line ending holds nothing to end --
        last = number == last_number and not line
        # -- where the line's text ends, and from where it holds one character and whitespace
        #    only (a thematic break can start nowhere before that): worked out once, so a
        #    line of many markers costs no rescan per marker --
        text_end = len(line.rstrip(" \t\r"))
        uniform_from = text_end
        while uniform_from and line[uniform_from - 1] in (line[text_end - 1], " ", "\t", "\r"):
            uniform_from -= 1
        offset = 0
        column = 0
        # -- the column where the content of the innermost container read so far starts --
        base = 0
        # -- the innermost quote's shift, and that of the whitespace being read --
        frame_shift = 0
        shift = 0
        matched = 0
        while matched < len(containers):
            content_column = containers[matched]
            if content_column is None:
                after = _after_quote_marker(line, offset, column, base, shift, frame_shift, True)
                if after is None:
                    break
                offset, column, frame_shift, shift = after
                base = 0
                matched += 1
                continue
            if offset >= text_end:
                # -- a blank line goes on in every list item up to the next block quote --
                following = bisect_left(quote_indices, matched)
                matched = (
                    quote_indices[following]
                    if following < len(quote_indices)
                    else len(containers)
                )
                if matched == len(containers):
                    base = containers[-1]  # type: ignore[assignment]
                continue
            reached, reached_column = _skip_indent(line, offset, column, content_column, shift)
            if reached_column < content_column:
                break
            offset, column, base = reached, reached_column, content_column
            matched += 1
        all_matched = matched == len(containers)
        rest_is_blank = offset >= text_end
        start, indent_column = _skip_indent(line, offset, column, 1 << 30, shift)
        if fence_character is not None or in_html:
            goes_on = all_matched and (
                not rest_is_blank
                # -- a blank line ends an HTML block that ends before one, and any other
                #    in a container whose content column it does not reach --
                or fence_character is not None
                or (html_closing is not None and indent_column >= base)
            )
            if goes_on:
                if fence_character is not None:
                    closing = indent_column - base < CODE_INDENT and FENCE_CLOSE_RE.match(
                        line, start
                    )
                    if (
                        closing
                        and closing.group(1)[0] == fence_character
                        and len(closing.group(1)) >= fence_length
                    ):
                        fence_character = None
                    layout.append(FENCED_LINE)
                else:
                    if html_closing is not None and html_closing.search(line, start, text_end):
                        in_html = False
                    layout.append(HTML_LINE)
                if number and not last:
                    paragraph_ends.append(number)
                continue
            # -- a line that leaves a container the block is in, or the blank line after an
            #    HTML block, closes it --
            fence_character = None
            in_html = False
        opened: list[int | None] = []
        while True:
            after = _after_quote_marker(line, offset, column, base, shift, frame_shift, False)
            if after is not None:
                offset, column, frame_shift, shift = after
                base = 0
                opened.append(None)
                continue
            start, start_column = _skip_indent(line, offset, column, base + CODE_INDENT, shift)
            if start_column - base >= CODE_INDENT:
                break
            marker = LIST_MARKER_RE.match(line, start)
            if marker is None or (
                start >= uniform_from and THEMATIC_BREAK_RE.match(line, start)
            ):
                break
            marker_column = start_column + len(marker.group("marker"))
            # -- the whitespace after a list marker counts its tabs from the quote's shift --
            content, content_column = _skip_indent(
                line, marker.end(), marker_column, 1 << 30, frame_shift
            )
            empty = content >= text_end
            if in_paragraph and all_matched and not opened and (
                empty or marker.group("number") not in (None, "1")
            ):
                # -- an empty item, or one numbered other than 1, does not interrupt --
                break
            if empty or content_column - marker_column > CODE_INDENT:
                # -- the content starts one column past the marker; the rest is indentation --
                base = marker_column + 1
            else:
                base = content_column
            offset, column, shift = content, content_column, frame_shift
            opened.append(base)
        rest_is_blank = offset >= text_end
        start, indent_column = _skip_indent(line, offset, column, base + CODE_INDENT, shift)
        indented = indent_column - base >= CODE_INDENT
        fence = html = None
        if not rest_is_blank and not indented:
            fence = FENCE_OPEN_RE.match(line, start)
            html = None if fence else _html_block_start(line, start)
            if html is not None and not html[1] and in_paragraph and not opened:
                # -- a lone tag does not interrupt a paragraph: it goes on with it --
                html = None
        # -- "===" or "---" (any length) underlines a paragraph of the same containers;
        #    anywhere else "===" is text --
        underlines = (
            in_paragraph
            and not opened
            and all_matched
            and fence is None
            and html is None
            and not indented
            and SETEXT_UNDERLINE_RE.match(line, start) is not None
        )
        interrupts = (
            underlines
            or fence is not None
            or html is not None
            or rest_is_blank
            or (not indented and PARAGRAPH_INTERRUPT_RE.match(line, start) is not None)
        )
        equals_line = (
            fence is None
            and html is None
            and interrupts
            and not indented
            and SETEXT_EQUALS_RE.match(line, start) is not None
        )
        lazy = (
            not opened
            and not all_matched
            and in_paragraph
            and not rest_is_blank
            and (not interrupts or equals_line)
            and not _ends_lazily(line, offset, column, shift, containers, matched, quote_indices)
        )
        if not lazy:
            del containers[matched:]
            while quote_indices and quote_indices[-1] >= matched:
                quote_indices.pop()
            for container in opened:
                if container is None:
                    quote_indices.append(len(containers))
                containers.append(container)
        # -- outside a paragraph: one this line opens a container for, or leaves --
        code = (
            not rest_is_blank
            and indented
            and (opened or not in_paragraph or not (all_matched or lazy))
        )
        # -- an indented line inside a paragraph is no code: it goes on with the paragraph --
        continues = (
            in_paragraph
            and not opened
            and (lazy or (all_matched and not rest_is_blank and not interrupts))
        )
        if number and not last and not continues:
            paragraph_ends.append(number)
        starts_paragraph = not continues and not rest_is_blank and not code and not interrupts
        in_paragraph = (
            continues
            or starts_paragraph
            or (not rest_is_blank and not code and equals_line and not underlines)
        )
        # -- a reference definition takes the place of a paragraph's first line (with its
        #    destination on the next line, of two): the line after it opens a block anew --
        if starts_paragraph:
            label = DEFINITION_LABEL_RE.match(line, start)
            if label is not None:
                if label.end() >= text_end:
                    pending_definition = number
                elif DEFINITION_TAIL_RE.match(line, label.end()):
                    definition_lines.append(number)
                    in_paragraph = False
        elif pending_definition == number - 1 and continues:
            if DEFINITION_TAIL_RE.match(line, LEADING_WHITESPACE_RE.match(line, offset).end()):
                definition_lines.append(number - 1)
                in_paragraph = False
        if fence is not None:
            fence_character = fence.group(0)[0]
            fence_length = len(fence.group(0))
            layout.append(FENCED_LINE)
        elif html is not None:
            html_closing = html[0]
            in_html = html_closing is None or not html_closing.search(line, start, text_end)
            layout.append(HTML_LINE)
        else:
            layout.append(CODE_LINE if code else offset)
    return lines, layout, paragraph_ends, definition_lines


def _line_starts(text: str) -> list[int]:
    starts = [0]
    position = text.find("\n")
    while position != -1:
        starts.append(position + 1)
        position = text.find("\n", position + 1)
    return starts


def _laid_out(text: str, layout: list[int]) -> str:
    """`text` with each line blanked as `layout` says.

    Container markers and their indentation, and every line that is code, fenced code or
    HTML, become spaces, so offsets stay the same and a link whose tail goes on in the next
    line of the same container reads as one with a line ending in a whitespace gap.
    """
    blanked: list[str] = []
    for line, prefix in zip(text.split("\n"), layout):
        if prefix < 0:
            kept = len(line.rstrip("\r"))
            blanked.append(" " * kept + line[kept:])
        else:
            blanked.append(" " * prefix + line[prefix:] if prefix else line)
    return "\n".join(blanked)


def _inline_targets(text: str, paragraph_ends: list[int]) -> list[str]:
    targets: list[str] = []
    matches = list(INLINE_LINK_START_RE.finditer(text))
    index = 0
    cursor = 0
    while index < len(matches):
        match = matches[index]
        index += 1
        # -- "\\[" is a literal bracket, which opens no link --
        if match.start() < cursor or _is_escaped(text, match.start()):
            continue
        start = match.end()
        boundary = bisect_left(paragraph_ends, start)
        limit = paragraph_ends[boundary] if boundary < len(paragraph_ends) else len(text)
        closing, _, saw_closing, exhausted = _scan_link_tail(text, start, limit)
        if closing != -1:
            targets.append(text[start:closing])
            cursor = closing + 1
            continue
        # -- an unclosed "[x](" that ran to the end of the text without a ")" leaves no
        #    later candidate a ")" either: stop instead of rescanning the rest --
        if exhausted and not saw_closing and limit == len(text):
            break
    return targets


def inline_link_targets(text: str, block_text: str | None = None) -> list[str]:
    """The raw tail of every inline link: destination and title, without the closing ")".

    `block_text` is `text` before its inline code spans and HTML comments were blanked
    (the blocks are read from it, see `_read_blocks`); without one, `text` itself.
    """
    _, layout, end_lines, _ = _read_blocks(text if block_text is None else block_text)
    line_starts = _line_starts(text)
    # -- a paragraph that ends before line n ends at the line ending before it --
    paragraph_ends = [line_starts[number] - 1 for number in end_lines]
    return _inline_targets(_laid_out(text, layout), paragraph_ends)


def normalize_reference_label(label: str) -> str:
    unescaped = re.sub(r"\\([\\\[\]])", r"\1", label)
    return re.sub(r"\s+", " ", unescaped.strip()).casefold()


def reference_link_targets(
    text: str, definition_starts_block: Callable[[re.Match[str]], bool] | None = None
) -> list[str]:
    """The destinations of the reference links whose label a definition in `text` names.

    A definition counts when `definition_starts_block` accepts it (it is asked in text
    order); without one, when it is indented by up to three spaces.
    """
    definition_matches = [
        match
        for match in REFERENCE_DEFINITION_RE.finditer(text)
        if (
            match.group("indent") in ("", " ", "  ", "   ")
            if definition_starts_block is None
            else definition_starts_block(match)
        )
    ]
    definitions = {
        normalize_reference_label(match.group("label")): match.group("target")
        for match in definition_matches
    }
    # -- definitions come from one finditer pass, so they are sorted and disjoint:
    #    bisect instead of a scan of every definition per usage --
    definition_starts = [definition.start() for definition in definition_matches]
    targets: list[str] = []
    for match in REFERENCE_USAGE_RE.finditer(text):
        position = bisect_right(definition_starts, match.start()) - 1
        if position >= 0 and match.start() < definition_matches[position].end():
            continue
        following = text[match.end() : match.end() + 1]
        if following == "(":
            continue
        label = match.group("label")
        key = normalize_reference_label(label or match.group("text"))
        if key in definitions:
            targets.append(definitions[key])
    return targets


def markdown_link_targets(text: str) -> list[str]:
    lines, layout, end_lines, definition_lines = _read_blocks(text)
    # -- fenced code and HTML blocks hold no inline content: emptied before code spans and
    #    comments are read, a backtick or "<!--" in them opens nothing outside --
    block_text = "\n".join(
        "" if kind in (FENCED_LINE, HTML_LINE) else line for line, kind in zip(lines, layout)
    )
    line_starts = _line_starts(block_text)
    # -- a paragraph that ends before line n ends at the line ending before it --
    paragraph_ends = [line_starts[number] - 1 for number in end_lines]
    text = _laid_out(without_inline_code_and_html_comments(block_text, paragraph_ends), layout)
    # -- a definition counts where the block structure has one start (see `_read_blocks`) --
    definition_starts = {line_starts[number] for number in definition_lines}

    def starts_block(match: re.Match[str]) -> bool:
        return match.start() in definition_starts

    targets = _inline_targets(text, paragraph_ends) + reference_link_targets(text, starts_block)
    # -- a destination made of a blanked comment is no link; a title may hold one --
    return [target for target in targets if "\0" not in _without_title(target)]


def _without_title(raw: str) -> str:
    """The destination of a raw link tail, read by the same scan that found the link."""
    target = raw.strip()
    tail = target + ")"
    closing, destination_end, _, _ = _scan_link_tail(tail, 0, len(tail))
    # -- an escaped line ending that closes the destination is trimmed, as markdown-it does --
    return target[:destination_end].rstrip() if closing == len(target) else target


def normalize_link_target(raw: str) -> str | None:
    target = raw.strip()
    is_unc_path = target.startswith("\\\\")
    if target.startswith("<"):
        closing = target.find(">")
        if closing == -1:
            return None
        target = target[1:closing]
    else:
        target = _without_title(target)
    # Unescape supported Markdown punctuation before Windows path separators.
    target = re.sub(r"\\([()\[\]'])", r"\1", target)
    target = unquote(target.split("#", 1)[0].split("?", 1)[0]).replace("\\", "/")
    if not target or (target.startswith("//") and not is_unc_path):
        return None
    if EXTERNAL_URI_RE.match(target):
        return None
    return target
