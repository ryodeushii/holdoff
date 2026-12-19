import "./calibration-view.css";
import template from "./calibration-view.html?raw";
import { node } from "./dom.ts";

export function mountCalibrationView() {
	const dialog = node<HTMLDialogElement>("#calibration");
	const hardware = node<HTMLDialogElement>("#hardware");
	dialog.innerHTML = template;
	node("#calibration-open").onclick = () => {
		hardware.close();
		dialog.showModal();
	};
	node("#calibration-close").onclick = () => dialog.close();
}
