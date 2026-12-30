"""Run isolated supply QA with --bin pointing to a local PostgreSQL bin directory."""
import argparse
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile

import psycopg
from psycopg.conninfo import make_conninfo


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bin", type=Path, required=True)
    parser.add_argument("--full", action="store_true", help="Run unittest discovery including the migration")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    env = {k: v for k, v in os.environ.items() if not k.startswith(("PG", "ERP_"))}
    env.update(PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1")
    with tempfile.TemporaryDirectory(prefix="erp-supply-qa-") as tmp:
        def run(tool, *params):
            program = args.bin.resolve() / (tool + (".exe" if os.name == "nt" else ""))
            subprocess.run([program, *params], check=True, cwd=tmp, env=env,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

        password = secrets.token_hex(24)
        pw = Path(tmp) / "pw"
        pw.write_text(password + "\n", encoding="ascii")
        run("initdb", "-D", "data", "-U", "postgres", "--auth=scram-sha-256",
            "--pwfile=pw", "--no-locale", "-E", "UTF8")
        pw.unlink()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        params = dict(user="postgres", password=password, port=port, host="127.0.0.1")
        run("pg_ctl", "-D", "data", "-l", "pg.log", "-o", f"-h 127.0.0.1 -p {port}", "-w", "start")
        try:
            with psycopg.connect(**params, hostaddr="127.0.0.1", dbname="postgres", autocommit=True) as db:
                if Path(db.execute("show data_directory").fetchone()[0]).resolve() != (Path(tmp) / "data").resolve():
                    raise RuntimeError("Unexpected test cluster")
                db.execute("create role service_role")
                db.execute("create database erp_conflict_test")
            env["ERP_CAS_TEST_DB_URL"] = make_conninfo(**params, dbname="erp_conflict_test")
            command = ["-m", "unittest", "discover", "-s", "tests"] if args.full else ["tests/test_supply_chain_migration.py"]
            subprocess.run([sys.executable, "-B", *command], check=True, cwd=root, env=env)
        finally:
            run("pg_ctl", "-D", "data", "-m", "fast", "-w", "stop")


if __name__ == "__main__":
    main()
