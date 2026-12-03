#!/usr/bin/env python3
"""
Upload Automation Assessment Rubric to Google Sheets via Composio

Uses the Composio Google Sheets integration to create a public spreadsheet.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path

DEFAULT_RUBRIC_PATH = Path(__file__).resolve().parent / "automation_assessment_rubric.xlsx"
DEFAULT_KAGAMI_ROOT = Path(os.environ.get("KAGAMI_ROOT", str(Path.home() / "projects" / "kagami")))

_DISCIPLINE_ROWS = [
    ['QA', 'Quality Assurance Engineer', 'Quality', '85%', '', 'High'],
    ['ENG', 'Software Engineer', 'Technical', '80%', '', 'High'],
    ['TPM', 'Technical Program Manager', 'Planning', '75%', '', 'High'],
    ['DE', 'Data Engineer', 'Data', '75%', '', 'High'],
    ['PM', 'Product Manager', 'Strategy', '70%', '', 'Medium'],
    ['DS', 'Data Scientist', 'Research', '70%', '', 'Medium'],
    ['Design', 'Product Designer', 'Creative', '70%', '', 'Medium'],
    ['PMM', 'Product Marketing Manager', 'Marketing', '65%', '', 'Medium'],
    ['EM', 'Engineering Manager', 'People', '60%', '75%', 'Low'],
    ['UXR', 'UX Researcher', 'Research', '55%', '', 'Low'],
]


def compute_average_pct(rows: list[list[str]]) -> str:
    """Compute formatted mean automation percentage across discipline rows."""
    values: list[float] = []
    for row in rows:
        if len(row) > 3 and isinstance(row[3], str) and row[3].endswith('%'):
            try:
                values.append(float(row[3][:-1]))
            except ValueError:
                continue
    if not values:
        return '0%'
    avg = sum(values) / len(values)
    return f'{avg:.1f}%' if avg % 1 else f'{int(avg)}%'


# Data to upload
SUMMARY_DATA = [
    ['Code', 'Role', 'Category', 'Automation %', 'Ceiling', 'Status'],
    *_DISCIPLINE_ROWS,
    ['', 'AVERAGE', '', compute_average_pct(_DISCIPLINE_ROWS), '', ''],
]

RUBRIC_DATA = [
    ['Score', 'Classification', 'Criteria', 'Weight'],
    ['3', 'Fully Automated', 'Task performed entirely by AI without human intervention', '100%'],
    ['2', 'Partially Automated', 'AI generates output but requires human review/approval', '66%'],
    ['1', 'AI-Assisted', 'AI provides recommendations but human performs the task', '33%'],
    ['0', 'Human Only', 'Task fundamentally requires human judgment, ethics, or relationship', '0%'],
]


def _load_composio_service(kagami_root: Path):
    candidates = [kagami_root / "packages", kagami_root]
    for candidate in candidates:
        if (candidate / "kagami").is_dir() and str(candidate) not in sys.path:
            sys.path.insert(0, str(candidate))
            break
    try:
        from kagami.core.services.composio import get_composio_service
    except ImportError as exc:
        raise RuntimeError(
            f"Could not import kagami.core.services.composio from {kagami_root}. "
            "Set KAGAMI_ROOT or pass --kagami-root."
        ) from exc
    return get_composio_service


def print_manual_instructions(rubric_path: Path) -> None:
    print("\nManual upload instructions:")
    print("1. Go to https://sheets.google.com")
    print("2. Click 'File > Import'")
    print(f"3. Upload: {rubric_path}")
    print("4. Click 'Share' > 'Anyone with the link'")
    print("5. Copy the link and share")


async def upload_rubric(
    title: str = "AI Workforce Automation Assessment Rubric",
    kagami_root: Path = DEFAULT_KAGAMI_ROOT,
    rubric_path: Path = DEFAULT_RUBRIC_PATH,
    dry_run: bool = False,
) -> dict | None:
    if dry_run:
        print(f"[dry-run] Would create spreadsheet '{title}' with {len(SUMMARY_DATA)} summary rows")
        return {"dry_run": True, "title": title, "rows": len(SUMMARY_DATA), "average": SUMMARY_DATA[-1][3]}

    try:
        get_composio_service = _load_composio_service(kagami_root)
        service = await get_composio_service()
        await service.initialize()

        print("Creating Google Sheet via Composio...")

        actions = await service.list_actions("googlesheets")
        print(f"Available Google Sheets actions: {actions}")

        result = await service.execute_action(
            "GOOGLESHEETS_CREATE_SPREADSHEET",
            {"title": title},
        )
        print(f"Created spreadsheet: {result}")

        spreadsheet_id = result.get('spreadsheetId') if isinstance(result, dict) else None
        if spreadsheet_id:
            await service.execute_action(
                "GOOGLESHEETS_BATCH_UPDATE",
                {
                    "spreadsheet_id": spreadsheet_id,
                    "range": f"Sheet1!A1:F{len(SUMMARY_DATA)}",
                    "values": SUMMARY_DATA,
                }
            )
            print("\nGoogle Sheet created!")
            print(f"URL: https://docs.google.com/spreadsheets/d/{spreadsheet_id}")
        return result if isinstance(result, dict) else None
    except Exception as exc:
        print(f"Error: {exc}")
        print_manual_instructions(rubric_path)
        return None


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Upload Automation Assessment Rubric to Google Sheets via Composio"
    )
    parser.add_argument(
        "--title",
        default="AI Workforce Automation Assessment Rubric",
        help="Spreadsheet title",
    )
    parser.add_argument(
        "--kagami-root",
        type=Path,
        default=DEFAULT_KAGAMI_ROOT,
        help="Path to the Kagami repository root",
    )
    parser.add_argument(
        "--rubric-path",
        type=Path,
        default=DEFAULT_RUBRIC_PATH,
        help="Fallback local rubric .xlsx path for manual instructions",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate payload and print summary without calling Composio",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    asyncio.run(
        upload_rubric(
            title=args.title,
            kagami_root=args.kagami_root,
            rubric_path=args.rubric_path,
            dry_run=args.dry_run,
        )
    )
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
