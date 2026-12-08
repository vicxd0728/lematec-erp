"""Add the ERP order's new select option without modifying order pages."""

import json
import os
from urllib.request import Request, urlopen

ORDERS = "https://api.notion.com/v1/databases/50b7ce68-437e-431f-9a4f-a0d0d65a7b25"
STATUS = "狀態"
WAITING = "待領料"


def request(method, body=None):
    headers = {
        "Authorization": "Bearer " + os.environ["NOTION_TOKEN"],
        "Notion-Version": "2022-06-28",
        "Content-Type": "application/json",
        "User-Agent": "lematec-erp-release",
    }
    data = json.dumps(body).encode() if body is not None else None
    with urlopen(Request(ORDERS, headers=headers, data=data, method=method), timeout=25) as response:
        return json.load(response)


def options():
    column = request("GET")["properties"][STATUS]
    if column["type"] != "select":
        raise RuntimeError("The original ERP status field is not a select")
    return column["select"]["options"]


def main():
    before = options()
    if WAITING not in {item["name"] for item in before}:
        retained = [{"id": item["id"]} for item in before]
        request("PATCH", {"properties": {STATUS: {"select": {
            "options": retained + [{"name": WAITING, "color": "orange"}],
        }}}})
    after = options()
    if not {item["id"] for item in before}.issubset({item["id"] for item in after}):
        raise RuntimeError("Previously configured order statuses were not preserved")
    if sum(item["name"] == WAITING for item in after) != 1:
        raise RuntimeError("Could not confirm the new ERP order status option")
    print("ERP order status option verified; no order pages written")


if __name__ == "__main__":
    main()
