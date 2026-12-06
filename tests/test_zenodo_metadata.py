""".zenodo.json and CITATION.cff describe the same software.

Zenodo archives each release from .zenodo.json (which, unlike CITATION.cff,
carries references and related links); GitHub's "Cite this repository" and
other tools read CITATION.cff. The fields both files hold must agree: title,
abstract/description, message/notes, keywords, licence, author ORCID, and
every reference DOI. The version is left out of .zenodo.json on purpose:
Zenodo takes it from the tag.
Author: Kishan Tiwari.
"""
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read_cff():
    """The top-level scalars, folded blocks (>-) and lists of CITATION.cff,
    plus the reference DOIs; enough for this check without PyYAML."""
    with open(os.path.join(ROOT, "CITATION.cff"), encoding="utf-8") as fh:
        lines = fh.read().splitlines()
    out, key, i = {}, None, 0
    while i < len(lines):
        line = lines[i]
        m = re.match(r"^([a-z-]+):\s*(.*)$", line)
        if m:
            key, val = m.group(1), m.group(2)
            if val == ">-":
                block = []
                while i + 1 < len(lines) and lines[i + 1].startswith("  ") and not lines[i + 1].lstrip().startswith("- "):
                    i += 1
                    block.append(lines[i].strip())
                out[key] = " ".join(block)
            elif val:
                out[key] = val.strip().strip('"')
            else:
                out[key] = []
        elif key and isinstance(out.get(key), list) and re.match(r"^  - [^:]+$", line):
            out[key].append(line[4:].strip())
        i += 1
    text = "\n".join(lines)
    out["orcid"] = re.search(r"orcid: https://orcid.org/(\S+)", text).group(1)
    refs = text[text.index("\nreferences:"):]
    out["ref_dois"] = re.findall(r"^\s+doi: (\S+)$", refs, re.M)
    return out


def test_zenodo_json_matches_citation_cff():
    cff = read_cff()
    with open(os.path.join(ROOT, ".zenodo.json"), encoding="utf-8") as fh:
        z = json.load(fh)
    assert z["title"] == cff["title"]
    assert z["description"] == cff["abstract"]
    assert z["notes"] == cff["message"]
    assert z["keywords"] == cff["keywords"]
    assert z["license"] == cff["license"]
    assert z["upload_type"] == "software" and "version" not in z
    assert [c.get("orcid") for c in z["creators"]] == [cff["orcid"]]
    assert len(cff["ref_dois"]) == len(z["references"]) == 3
    for doi in cff["ref_dois"]:
        assert any(r.endswith("https://doi.org/" + doi) for r in z["references"]), doi
    assert any(r["identifier"] == cff["url"] for r in z["related_identifiers"])
