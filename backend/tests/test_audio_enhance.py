"""远场课堂录音 ffmpeg 轻量人声增强预处理与零故障回退离线单测（Batch C）。

全程 mock 子进程与二进制探测，0 次触发任何外部付费 API。
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services import audio_processing  # noqa: E402


class AudioEnhanceTranscodeTestCase(unittest.TestCase):
    """覆盖 light / denoise / off / RuntimeError 自动回退 / 非法值归一化 / enhance=False 六大场景。"""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.input_audio = self.root / "classroom_raw.webm"
        self.input_audio.write_bytes(b"fake-opus-webm-stream")
        self.output_mp3 = self.root / "classroom_raw_std16k.mp3"

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _make_fake_runner(self, recorded_cmds: list[list[str]]):
        def _fake_run(args: list[str]) -> subprocess.CompletedProcess[str]:
            recorded_cmds.append(list(args))
            Path(args[-1]).write_bytes(b"ID3-fake-standard-16k-mono-mp3")
            return subprocess.CompletedProcess(args=args, returncode=0, stdout="", stderr="")

        return _fake_run

    @staticmethod
    def _assert_standard_mp3_encoding_args(test_case: unittest.TestCase, cmd: list[str]) -> None:
        for expected in ("-vn", "-ar", "16000", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "64k", "-f", "mp3"):
            test_case.assertIn(expected, cmd)
        ar_idx = cmd.index("-ar")
        ac_idx = cmd.index("-ac")
        codec_idx = cmd.index("-c:a")
        bitrate_idx = cmd.index("-b:a")
        test_case.assertEqual(cmd[ar_idx + 1], "16000")
        test_case.assertEqual(cmd[ac_idx + 1], "1")
        test_case.assertEqual(cmd[codec_idx + 1], "libmp3lame")
        test_case.assertEqual(cmd[bitrate_idx + 1], "64k")

    def test_01_light_mode_injects_light_filter_and_keeps_standard_args(self) -> None:
        """① 模式 light：命令含 '-af' 且值等于 AUDIO_ENHANCE_FILTERS['light']，仍保留标准 16k 单声道 64k MP3 参数。"""
        recorded: list[list[str]] = []
        with patch.object(audio_processing, "_resolve_ffmpeg", return_value="ffmpeg"), patch.object(
            audio_processing, "_run_ffmpeg", side_effect=self._make_fake_runner(recorded)
        ), patch.object(audio_processing.settings, "AUDIO_ENHANCE_MODE", "light"):
            result = audio_processing._transcode_to_standard_mp3(self.input_audio, self.output_mp3)

        self.assertEqual(result, self.output_mp3)
        self.assertEqual(len(recorded), 1)
        cmd = recorded[0]
        self.assertIn("-af", cmd)
        vn_idx = cmd.index("-vn")
        af_idx = cmd.index("-af")
        self.assertEqual(af_idx, vn_idx + 1)
        self.assertEqual(cmd[af_idx + 1], audio_processing.AUDIO_ENHANCE_FILTERS["light"])
        self._assert_standard_mp3_encoding_args(self, cmd)

    def test_02_denoise_mode_injects_afftdn_filter(self) -> None:
        """② 模式 denoise：'-af' 参数含 'afftdn'。"""
        recorded: list[list[str]] = []
        with patch.object(audio_processing, "_resolve_ffmpeg", return_value="ffmpeg"), patch.object(
            audio_processing, "_run_ffmpeg", side_effect=self._make_fake_runner(recorded)
        ), patch.object(audio_processing.settings, "AUDIO_ENHANCE_MODE", "denoise"):
            result = audio_processing._transcode_to_standard_mp3(self.input_audio, self.output_mp3)

        self.assertEqual(result, self.output_mp3)
        self.assertEqual(len(recorded), 1)
        cmd = recorded[0]
        self.assertIn("-af", cmd)
        af_value = cmd[cmd.index("-af") + 1]
        self.assertIn("afftdn", af_value)
        self.assertEqual(af_value, audio_processing.AUDIO_ENHANCE_FILTERS["denoise"])
        self._assert_standard_mp3_encoding_args(self, cmd)

    def test_03_off_mode_omits_af_filter(self) -> None:
        """③ 模式 off：命令不含 '-af'。"""
        recorded: list[list[str]] = []
        with patch.object(audio_processing, "_resolve_ffmpeg", return_value="ffmpeg"), patch.object(
            audio_processing, "_run_ffmpeg", side_effect=self._make_fake_runner(recorded)
        ), patch.object(audio_processing.settings, "AUDIO_ENHANCE_MODE", "off"):
            result = audio_processing._transcode_to_standard_mp3(self.input_audio, self.output_mp3)

        self.assertEqual(result, self.output_mp3)
        self.assertEqual(len(recorded), 1)
        self.assertNotIn("-af", recorded[0])
        self._assert_standard_mp3_encoding_args(self, recorded[0])

    def test_04_filter_runtime_error_cleans_partial_file_and_falls_back_without_af(self) -> None:
        """④ 首次带 '-af' 抛 RuntimeError：清理残存输出并自动重试不含 '-af' 的原命令，成功返回 output_path。"""
        recorded: list[list[str]] = []
        partial_cleaned_before_retry = False

        def _flaky_runner(args: list[str]) -> subprocess.CompletedProcess[str]:
            nonlocal partial_cleaned_before_retry
            recorded.append(list(args))
            target = Path(args[-1])
            if "-af" in args:
                target.write_bytes(b"corrupted-partial-mp3")
                raise RuntimeError("ffmpeg 处理失败（退出码 1）：No such filter: 'dynaudnorm'")
            partial_cleaned_before_retry = not target.exists()
            target.write_bytes(b"ID3-clean-fallback-mp3")
            return subprocess.CompletedProcess(args=args, returncode=0, stdout="", stderr="")

        with patch.object(audio_processing, "_resolve_ffmpeg", return_value="ffmpeg"), patch.object(
            audio_processing, "_run_ffmpeg", side_effect=_flaky_runner
        ), patch.object(audio_processing.settings, "AUDIO_ENHANCE_MODE", "light"):
            with self.assertLogs(audio_processing.logger, level="WARNING") as captured_logs:
                result = audio_processing._transcode_to_standard_mp3(self.input_audio, self.output_mp3)

        self.assertEqual(result, self.output_mp3)
        self.assertEqual(len(recorded), 2)
        self.assertIn("-af", recorded[0])
        self.assertNotIn("-af", recorded[1])
        self.assertTrue(partial_cleaned_before_retry)
        self.assertEqual(self.output_mp3.read_bytes(), b"ID3-clean-fallback-mp3")
        self.assertTrue(
            any("[AUDIO] 人声增强失败，回退原始转码：" in msg for msg in captured_logs.output)
        )

    def test_05_invalid_mode_falls_back_to_light(self) -> None:
        """⑤ 非法模式值（如 'invalid_mode'）：统一按 light 处理。"""
        recorded: list[list[str]] = []
        with patch.object(audio_processing, "_resolve_ffmpeg", return_value="ffmpeg"), patch.object(
            audio_processing, "_run_ffmpeg", side_effect=self._make_fake_runner(recorded)
        ), patch.object(audio_processing.settings, "AUDIO_ENHANCE_MODE", "invalid_mode"):
            result = audio_processing._transcode_to_standard_mp3(self.input_audio, self.output_mp3)

        self.assertEqual(result, self.output_mp3)
        self.assertEqual(len(recorded), 1)
        cmd = recorded[0]
        self.assertIn("-af", cmd)
        self.assertEqual(cmd[cmd.index("-af") + 1], audio_processing.AUDIO_ENHANCE_FILTERS["light"])

    def test_06_enhance_false_skips_af_even_when_mode_enabled(self) -> None:
        """⑥ enhance=False：即使配置为 light/denoise，命令仍不含 '-af'。"""
        recorded: list[list[str]] = []
        with patch.object(audio_processing, "_resolve_ffmpeg", return_value="ffmpeg"), patch.object(
            audio_processing, "_run_ffmpeg", side_effect=self._make_fake_runner(recorded)
        ), patch.object(audio_processing.settings, "AUDIO_ENHANCE_MODE", "light"):
            result = audio_processing._transcode_to_standard_mp3(
                self.input_audio,
                self.output_mp3,
                enhance=False,
            )

        self.assertEqual(result, self.output_mp3)
        self.assertEqual(len(recorded), 1)
        self.assertNotIn("-af", recorded[0])
        self._assert_standard_mp3_encoding_args(self, recorded[0])


if __name__ == "__main__":
    unittest.main()
