"""Pure-stdlib document exporter for Markdown, HTML, and OOXML DOCX with AIP/0.1 marks."""

from __future__ import annotations

import html
import io
import re
import zipfile
from typing import Any
from xml.sax.saxutils import escape as xml_escape

try:
    from authority import AIP_MARK, block_to_text, provenance_stats
except ImportError:  # pragma: no cover
    from .authority import AIP_MARK, PASTED_MARK, REFRAMED_MARK, block_to_text, provenance_stats


def _slugify(title: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
    return slug or "document"


def _marks_of(child: dict[str, Any]) -> tuple[bool, str, bool, bool, bool, bool, bool]:
    marks = child.get("marks") or []
    is_ai = False
    agent = "agent"
    is_reframed = False
    is_pasted = False
    is_bold = False
    is_italic = False
    is_code = False
    for m in marks:
        mtype = m.get("type")
        if mtype == AIP_MARK:
            is_ai = True
            agent = str((m.get("attrs") or {}).get("agent") or "agent")
        elif mtype == REFRAMED_MARK:
            is_reframed = True
        elif mtype == PASTED_MARK:
            is_pasted = True
        elif mtype == "bold":
            is_bold = True
        elif mtype == "italic":
            is_italic = True
        elif mtype == "code":
            is_code = True
    return is_ai, agent, is_reframed, is_pasted, is_bold, is_italic, is_code


def export_markdown(doc: dict[str, Any], title: str) -> dict[str, Any]:
    stats = provenance_stats(doc)
    pasted_meta = (
        f" | {stats.get('pastedWords', 0)} pasted ({stats.get('pastedPercent', 0)}%)"
        if stats.get("pastedWords", 0) > 0
        else ""
    )
    lines = [
        f"# {title}",
        "",
        f"<!-- AIP Metadata: {stats['words']} words | {stats['aiWords']} AI ({stats['aiPercent']}%){pasted_meta} | Standard: AIP/0.1 -->",
        "",
    ]

    for block in doc.get("content") or []:
        btype = block.get("type")
        if btype in ("paragraph", "heading"):
            prefix = "#" * int((block.get("attrs") or {}).get("level") or 1) + " " if btype == "heading" else ""
            buf: list[str] = []
            for child in block.get("content") or []:
                if child.get("type") != "text":
                    continue
                is_ai, agent, is_reframed, is_pasted, is_bold, is_italic, is_code = _marks_of(child)
                text = child.get("text") or ""
                if is_bold:
                    text = f"**{text}**"
                if is_italic:
                    text = f"*{text}*"
                if is_code:
                    text = f"`{text}`"
                if is_ai:
                    safe_agent = html.escape(agent, quote=True)
                    buf.append(f'<span data-ai="true" class="aip" data-ai-agent="{safe_agent}">{text}</span>')
                elif is_pasted:
                    buf.append(f'<span data-pasted="true" class="aip-pasted">{text}</span>')
                elif is_reframed:
                    buf.append(f'<span data-human-reframed="true" class="aip-reframed">{text}</span>')
                else:
                    buf.append(text)
            lines.append(prefix + "".join(buf))
            lines.append("")
        else:
            lines.append(block_to_text(block))
            lines.append("")

    content = "\n".join(lines).strip() + "\n"
    return {
        "mimeType": "text/markdown",
        "filename": f"{_slugify(title)}.md",
        "content": content,
        "stats": stats,
    }


def export_html(doc: dict[str, Any], title: str) -> dict[str, Any]:
    stats = provenance_stats(doc)
    safe_title = html.escape(title)
    body_parts: list[str] = []

    def render_inlines(block: dict[str, Any]) -> str:
        out: list[str] = []
        for child in block.get("content") or []:
            if child.get("type") != "text":
                continue
            is_ai, agent, is_reframed, is_pasted, is_bold, is_italic, is_code = _marks_of(child)
            inner = html.escape(child.get("text") or "")
            if is_bold:
                inner = f"<strong>{inner}</strong>"
            if is_italic:
                inner = f"<em>{inner}</em>"
            if is_code:
                inner = f"<code>{inner}</code>"
            if is_ai:
                safe_agent = html.escape(agent, quote=True)
                out.append(
                    f'<span data-ai="true" class="aip" data-ai-agent="{safe_agent}" '
                    f'title="AI-origin ({safe_agent})">{inner}<sup class="aip-badge">AI</sup></span>'
                )
            elif is_pasted:
                out.append(
                    f'<span data-pasted="true" class="aip-pasted" '
                    f'title="Pasted from external source (unverified origin)">{inner}<sup class="aip-pasted-badge">PASTED</sup></span>'
                )
            elif is_reframed:
                out.append(
                    f'<span data-human-reframed="true" class="aip-reframed" '
                    f'title="Human idea (voice reframed)">{inner}</span>'
                )
            else:
                out.append(inner)
        return "".join(out)

    for block in doc.get("content") or []:
        btype = block.get("type")
        if btype == "heading":
            lvl = int((block.get("attrs") or {}).get("level") or 1)
            body_parts.append(f"<h{lvl}>{render_inlines(block)}</h{lvl}>")
        elif btype == "blockquote":
            inner_html = "".join(f"<p>{render_inlines(c)}</p>" for c in (block.get("content") or []))
            body_parts.append(f"<blockquote>{inner_html}</blockquote>")
        elif btype == "bulletList":
            items = "".join(
                f"<li>{''.join(render_inlines(c) for c in (li.get('content') or []))}</li>"
                for li in (block.get("content") or [])
            )
            body_parts.append(f"<ul>{items}</ul>")
        elif btype == "orderedList":
            items = "".join(
                f"<li>{''.join(render_inlines(c) for c in (li.get('content') or []))}</li>"
                for li in (block.get("content") or [])
            )
            body_parts.append(f"<ol>{items}</ol>")
        elif btype == "codeBlock":
            body_parts.append(f"<pre><code>{html.escape(block_to_text(block))}</code></pre>")
        elif btype == "horizontalRule":
            body_parts.append("<hr>")
        else:
            body_parts.append(f"<p>{render_inlines(block)}</p>")

    pasted_pill = (
        f'<span class="aip-pasted-pill">{stats.get("pastedPercent", 0)}% pasted ({stats.get("pastedWords", 0)} words)</span>'
        if stats.get("pastedWords", 0) > 0
        else ""
    )
    html_doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>{safe_title}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="aip-version" content="0.1">
  <style>
    body {{
      font-family: "Crimson Pro", Georgia, serif;
      line-height: 1.75;
      color: #1e293b;
      max-width: 760px;
      margin: 40px auto;
      padding: 0 20px;
    }}
    h1 {{ font-size: 2.2rem; margin-bottom: 0.5rem; color: #0f172a; }}
    h2 {{ font-size: 1.6rem; margin-top: 1.8rem; }}
    h3 {{ font-size: 1.3rem; margin-top: 1.4rem; }}
    p {{ margin: 1rem 0; font-size: 1.1rem; }}
    blockquote {{ border-left: 3px solid #cbd5e1; padding-left: 1rem; color: #475569; font-style: italic; }}
    .aip {{
      background-color: rgba(99, 102, 241, 0.12);
      border-bottom: 1.5px dashed #6366f1;
      border-radius: 3px;
      padding: 1px 4px;
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
    }}
    .aip-badge {{
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 0.65rem;
      font-weight: 700;
      color: #4f46e5;
      margin-left: 2px;
      letter-spacing: 0.5px;
      user-select: none;
    }}
    .aip-reframed {{
      border-bottom: 1.5px dotted #10b981;
      border-radius: 2px;
      padding: 1px 2px;
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
    }}
    .aip-pasted {{
      background-color: rgba(245, 158, 11, 0.14);
      border-bottom: 1.5px dashed #d97706;
      border-radius: 3px;
      padding: 1px 4px;
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
    }}
    .aip-pasted-badge {{
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 0.65rem;
      font-weight: 700;
      color: #b45309;
      margin-left: 2px;
      letter-spacing: 0.5px;
      user-select: none;
    }}
    .aip-pasted-pill {{
      background: #fef3c7;
      color: #b45309;
      padding: 3px 8px;
      border-radius: 9999px;
      font-weight: 600;
      font-size: 0.75rem;
      margin-left: 6px;
    }}
    .aip-header {{
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 12px 16px;
      margin-bottom: 2rem;
      font-size: 0.85rem;
      color: #64748b;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }}
    .aip-pill {{
      background: #e0e7ff;
      color: #3730a3;
      padding: 3px 8px;
      border-radius: 9999px;
      font-weight: 600;
      font-size: 0.75rem;
    }}
  </style>
</head>
<body>
  <div class="aip-header">
    <div><strong>Document Provenance</strong> (AIP/0.1 Standard): {stats['words']} words total</div>
    <div><span class="aip-pill">{stats['aiPercent']}% AI ({stats['aiWords']} words)</span>{pasted_pill}</div>
  </div>
  <h1>{safe_title}</h1>
  {"".join(body_parts)}
</body>
</html>
"""
    return {
        "mimeType": "text/html",
        "filename": f"{_slugify(title)}.html",
        "content": html_doc,
        "stats": stats,
    }


def _docx_run(
    text: str,
    *,
    is_ai: bool = False,
    is_pasted: bool = False,
    bold: bool = False,
    italic: bool = False,
) -> str:
    if is_ai:
        rendered = f"{text} [AI]"
    elif is_pasted:
        rendered = f"{text} [PASTED]"
    else:
        rendered = text
    rpr_parts: list[str] = []
    if bold:
        rpr_parts.append("<w:b/>")
    if italic:
        rpr_parts.append("<w:i/>")
    if is_ai:
        rpr_parts.append('<w:color w:val="3730A3"/>')
        rpr_parts.append('<w:shd w:val="clear" w:color="auto" w:fill="EEF2FF"/>')
    elif is_pasted:
        rpr_parts.append('<w:color w:val="B45309"/>')
        rpr_parts.append('<w:shd w:val="clear" w:color="auto" w:fill="FEF3C7"/>')
    else:
        rpr_parts.append('<w:color w:val="1E293B"/>')
    rpr = f"<w:rPr>{''.join(rpr_parts)}</w:rPr>" if rpr_parts else ""
    return f'<w:r>{rpr}<w:t xml:space="preserve">{xml_escape(rendered)}</w:t></w:r>'


def _docx_paragraph(runs_xml: str, style: Optional[str] = None) -> str:
    ppr = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
    return f"<w:p>{ppr}{runs_xml}</w:p>"


def export_docx(doc: dict[str, Any], title: str) -> dict[str, Any]:
    stats = provenance_stats(doc)
    paragraphs: list[str] = [_docx_paragraph(_docx_run(title, bold=True), style="Title")]

    def collect_runs(block: dict[str, Any]) -> str:
        buf: list[str] = []
        for child in block.get("content") or []:
            if child.get("type") != "text":
                continue
            is_ai, _agent, _is_reframed, is_pasted, is_bold, is_italic, _is_code = _marks_of(child)
            buf.append(
                _docx_run(
                    child.get("text") or "",
                    is_ai=is_ai,
                    is_pasted=is_pasted,
                    bold=is_bold,
                    italic=is_italic,
                )
            )
        return "".join(buf)

    for block in doc.get("content") or []:
        btype = block.get("type")
        if btype == "heading":
            lvl = int((block.get("attrs") or {}).get("level") or 1)
            style = "Heading1" if lvl == 1 else "Heading2" if lvl == 2 else "Heading3"
            paragraphs.append(_docx_paragraph(collect_runs(block), style=style))
        elif btype == "paragraph":
            paragraphs.append(_docx_paragraph(collect_runs(block)))
        elif btype == "blockquote":
            for c in block.get("content") or []:
                paragraphs.append(_docx_paragraph(collect_runs(c)))
        elif btype in ("bulletList", "orderedList"):
            idx = 1
            for li in block.get("content") or []:
                prefix = "• " if btype == "bulletList" else f"{idx}. "
                idx += 1
                inner = "".join(collect_runs(c) for c in (li.get("content") or []))
                paragraphs.append(_docx_paragraph(_docx_run(prefix) + inner))
        else:
            paragraphs.append(_docx_paragraph(_docx_run(block_to_text(block))))

    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{''.join(paragraphs)}<w:sectPr/></w:body>"
        "</w:document>"
    )

    content_types_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/styles.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        "</Types>"
    )

    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="word/document.xml"/>'
        "</Relationships>"
    )

    doc_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" '
        'Target="styles.xml"/>'
        "</Relationships>"
    )

    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
        '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/>'
        '<w:rPr><w:b/><w:sz w:val="44"/></w:rPr></w:style>'
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>'
        '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>'
        '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/>'
        '<w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>'
        '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/>'
        '<w:rPr><w:b/><w:sz w:val="22"/></w:rPr></w:style>'
        "</w:styles>"
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types_xml)
        zf.writestr("_rels/.rels", rels_xml)
        zf.writestr("word/_rels/document.xml.rels", doc_rels_xml)
        zf.writestr("word/styles.xml", styles_xml)
        zf.writestr("word/document.xml", document_xml)

    return {
        "mimeType": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "filename": f"{_slugify(title)}.docx",
        "content": buf.getvalue(),
        "stats": stats,
    }
