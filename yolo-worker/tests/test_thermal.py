"""Thermal cameras: image preparation, temperature polling and pushed events."""
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import thermal as T  # noqa: E402
from test_detector import make_detector, run_for  # noqa: E402

TMA = b"""<?xml version="1.0" encoding="UTF-8"?>
<EventNotificationAlert version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
<ipAddress>10.0.0.21</ipAddress><channelID>2</channelID><eventType>TMA</eventType>
<eventState>active</eventState><eventDescription>Temperature Measurement Alarm</eventDescription>
<ThermometryAlarm><ruleName>Compresor</ruleName><currTemperature>92.4</currTemperature>
<alarmTemperature>80</alarmTemperature></ThermometryAlarm></EventNotificationAlert>"""


def test_prep_black_hot_becomes_white_hot_grey():
    img = np.zeros((40, 60, 3), np.uint8)
    img[10:20, 10:20] = 0       # hot object is black in black-hot
    img[img.sum(axis=2) == 0] = 0
    img[:, 30:] = 200           # cold background bright
    out = T.thermal_prep(img, "black")
    assert out.shape == img.shape
    assert (out[..., 0] == out[..., 1]).all()        # grey
    assert out[15, 15, 0] > out[15, 45, 0]            # hot object now brighter
    assert T.thermal_prep(img, None) is img


def test_parse_max_temperature_json_and_xml():
    js = '{"ThermometryRulesTemperatureInfoList":{"ThermometryRulesTemperatureInfo":[' \
         '{"id":1,"maxTemperature":41.5,"minTemperature":20},{"id":2,"maxTemperature":77.25}]}}'
    assert T.parse_max_temperature(js) == 77.25
    xml = "<List><Info><maxTemperature>55.0</maxTemperature></Info><Info><maxTemperature>61.2</maxTemperature></Info></List>"
    assert T.parse_max_temperature(xml) == 61.2
    assert T.parse_max_temperature("{}") is None


def test_parse_pushed_temperature_alarm():
    ev = T.parse_event(TMA, "application/xml")
    assert ev["label"] == "temperature" and ev["temperature"] == 92.4 and ev["ip"] == "10.0.0.21"
    assert "92.4 °C" in ev["detail"] and "Compresor" in ev["detail"]
    assert T.parse_event(TMA.replace(b"TMA", b"videoloss"), "application/xml") is None
    assert T.parse_event(TMA.replace(b">active<", b">inactive<"), "application/xml") is None
    fire = TMA.replace(b"TMA", b"fireDetection")
    assert T.parse_event(fire, "application/xml")["label"] == "fire"


class FakeDev:
    def __init__(self, temps):
        self.info = SimpleNamespace(vendor="hikvision")
        self.temps = temps
        self.paths = []

    def _req(self, method, path):
        self.paths.append(path)
        return SimpleNamespace(text='{"maxTemperature": %s}' % self.temps.pop(0))


def test_polling_alerts_above_limit_once_per_window():
    alerts = []
    dev = FakeDev([45, 85.5, 90, 91])
    mon = T.TemperatureMonitor(lambda c, l, d: alerts.append((c, l, d)), device_factory=lambda cam: dev)
    mon.set_cameras([{"id": "th1", "rtspUrl": "rtsp://u:p@10.0.0.21/Streaming/Channels/201", "tempLimit": 80,
                      "thermalChannel": 2}, {"id": "cam", "rtspUrl": "rtsp://10.0.0.5/1"}])
    assert mon.poll(now=1000) == 0
    assert mon.poll(now=1010) == 1
    assert alerts[0][:2] == ("th1", "temperature") and "85.5 °C" in alerts[0][2] and "80" in alerts[0][2]
    assert mon.poll(now=1020) == 0                        # within TEMP_REPEAT_S
    assert mon.poll(now=1010 + T.TEMP_REPEAT_S + 1) == 1  # still hot later: again
    assert dev.paths[0] == "/ISAPI/Thermal/channels/2/thermometry/1/rulesTemperatureInfo?format=json"


def test_push_is_matched_by_camera_ip():
    alerts = []
    mon = T.TemperatureMonitor(lambda c, l, d: alerts.append((c, l)), device_factory=lambda cam: None)
    mon.set_cameras([{"id": "vis", "rtspUrl": "rtsp://10.0.0.21/101"},
                     {"id": "th", "rtspUrl": "rtsp://10.0.0.21/201", "thermal": "white"}])
    assert mon.handle_push(TMA, "application/xml", "192.168.1.9", now=5)   # IP from the XML
    assert alerts == [("th", "temperature")]
    assert not mon.handle_push(TMA, "application/xml", "10.9.9.9", now=6)  # repeat window


def test_detector_feeds_thermal_cameras_a_grey_image():
    det, model, _, _ = make_detector(n_cams=1)
    seen = []
    orig = model.predict

    def spy(source, **kw):
        seen.extend(source)
        return orig(source, **kw)

    model.predict = spy
    det.set_cameras([{"id": "cam0", "rtspUrl": "rtsp://h/0", "alarmType": "person", "thermal": "white"}])
    run_for(det, 1000.0, 3)
    assert seen and all((im[..., 0] == im[..., 2]).all() for im in seen)
