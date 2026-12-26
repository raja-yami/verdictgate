import os
import stat


def test_file_mode_readonly(tmp_path):
    target = tmp_path / "secret.txt"
    target.write_text("data")
    os.chmod(target, stat.S_IRUSR)
    assert (target.stat().st_mode & 0o777) == 0o400
