"""Export one DataHarmonizer template class as the JSON the grid prototype loads.

Mirrors what AppContext.useTemplate() and DataHarmonizer.updateSources() compute
for a class (sections, slots, datatype, picklist options with is_a depth), so the
prototype sees the same column definitions DataHarmonizer would.

Usage:
  python3 -I scripts/export_class.py <schema.json> <ClassName> <out.json> [data.tsv ...]
"""
import csv
import json
import re
import sys


def lower_with_spaces(name):
    return re.sub(r"(?<!^)(?=[A-Z])", " ", name).lower()


def lookup(table, name):
    if name in table:
        return table[name]
    alt = lower_with_spaces(name)
    return table.get(alt)


def options_for(enum, menu):
    """Same flattening as updateSources(): parent before children, depth from is_a.
    Each option records the menu (enum) it came from."""
    out, stack = [], []
    for pv in (enum.get("permissible_values") or {}).values():
        code = pv["text"]
        if "is_a" in pv and pv["is_a"] in stack:
            level = stack.index(pv["is_a"]) + 1
            del stack[level:]
            stack.append(code)
        else:
            level = 0
            stack = [code]
        out.append({"_id": code, "label": pv.get("title") or code, "depth": level, "menu": menu})
    return out


def export(schema_path, class_name, data_paths):
    schema = json.load(open(schema_path, encoding="utf-8"))
    cls = schema["classes"][class_name]
    types, enums = schema.get("types", {}), schema.get("enums", {})
    attrs = sorted(cls["attributes"].values(), key=lambda a: a.get("rank", 0))

    sections, slots = [], []
    for a in attrs:
        title = a.get("slot_group") or "Generic"
        if not sections or sections[-1]["title"] != title:
            sections.append({"title": title, "children": []})
        ranges = [x["range"] for x in a["any_of"]] if "any_of" in a else [a.get("range")]
        slot = {
            "name": a["name"],
            "title": a.get("title", a["name"]),
            "section_title": title,
            "required": bool(a.get("required")),
            "recommended": bool(a.get("recommended")),
            "multivalued": bool(a.get("multivalued")),
            "identifier": bool(a.get("identifier")),
            "description": a.get("description", ""),
            "datatype": None,
            "sources": [],
            "options": [],
        }
        for r in ranges:
            if r is None:
                continue
            t = lookup(types, r)
            if t is not None:
                slot["datatype"] = {
                    "WhitespaceMinimizedString": "xsd:token",
                    "string": "string",
                    "Provenance": "Provenance",
                }.get(r, t.get("uri"))
                continue
            e = lookup(enums, r)
            if e is not None:
                slot["sources"].append(r)
                slot["options"].extend(options_for(e, r))
        sections[-1]["children"].append(slot["name"])
        slots.append(slot)

    data = []
    for p in data_paths:
        with open(p, encoding="utf-8") as fh:
            rows = list(csv.reader(fh, delimiter="\t"))
        for row in rows[2:]:  # two header rows: sections, then slot titles
            if any(c.strip() for c in row):
                data.append([(row[i] if i < len(row) else "") or None for i in range(len(slots))])

    menus = {name: (enums[name].get("title") or name) for s in slots for name in s["sources"] if name in enums}
    return {"schema": schema.get("name"), "menus": menus, "version": schema.get("version"),
            "class_name": class_name, "sections": sections, "slots": slots, "data": data}


if __name__ == "__main__":
    out = export(sys.argv[1], sys.argv[2], sys.argv[4:])
    with open(sys.argv[3], "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False)
    print(f"{out['class_name']}: {len(out['slots'])} slots, {len(out['sections'])} sections, "
          f"{len(out['data'])} rows")
