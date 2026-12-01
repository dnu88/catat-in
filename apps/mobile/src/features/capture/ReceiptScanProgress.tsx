import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Image, Pressable, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";

import { useReducedMotionPreference } from "../../components/motion/entrance";
import { experienceTokens } from "../../theme/experience-tokens";
import { financeEditorial as fe } from "../../theme/finance-editorial";

const PHASE_MS = 2500;
const LOOP_MS = 1600;
const THUMBNAIL_HEIGHT = 88;
const BEAM_HEIGHT = 3;
const DOT_OPACITY = [
	[1, 0.3, 0.3, 1],
	[0.3, 1, 0.3, 0.3],
	[0.3, 0.3, 1, 0.3],
];

const copy = {
	id: {
		scanning: "Memindai struk…",
		steps: ["Membaca struk", "Mengenali nominal & tanggal", "Menyusun transaksi"],
		cancel: "Batalkan",
		change: "Ganti Foto",
	},
	en: {
		scanning: "Scanning receipt…",
		steps: ["Reading receipt", "Detecting amount & date", "Building transaction"],
		cancel: "Cancel",
		change: "Change photo",
	},
};

export function ReceiptScanProgress({
	uri,
	isEn,
	onCancel,
	onChange,
}: {
	uri: string;
	isEn: boolean;
	onCancel: () => void;
	onChange: () => void;
}) {
	const labels = isEn ? copy.en : copy.id;
	const [building, setBuilding] = useState(false);
	const progress = useRef(new Animated.Value(0)).current;
	const reduceMotion = useReducedMotionPreference();
	const animate = reduceMotion === false;

	useEffect(() => {
		const timer = setTimeout(() => setBuilding(true), PHASE_MS);
		return () => clearTimeout(timer);
	}, []);

	useEffect(() => {
		if (!animate) return;
		const loop = Animated.loop(Animated.timing(progress, {
			toValue: 1,
			duration: LOOP_MS,
			easing: Easing.linear,
			isInteraction: false,
			useNativeDriver: false,
		}));
		loop.start();
		return () => {
			loop.stop();
			progress.setValue(0);
		};
	}, [animate, progress]);

	const beamTravel = THUMBNAIL_HEIGHT - BEAM_HEIGHT;
	const translateY = animate
		? progress.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, beamTravel, 0] })
		: beamTravel / 2;

	return (
		<View testID="capture-receipt-scan-card" style={styles.card}>
			<View style={styles.body}>
				<View style={styles.thumbnail}>
					<Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
					<Animated.View pointerEvents="none" style={[styles.beam, { transform: [{ translateY }] }]}>
						<LinearGradient
							colors={[`${fe.blueGlow}00`, fe.blueGlow, `${fe.blueGlow}00`]}
							start={{ x: 0, y: 0.5 }}
							end={{ x: 1, y: 0.5 }}
							style={StyleSheet.absoluteFill}
						/>
					</Animated.View>
				</View>
				<View style={styles.details}>
					<View style={styles.statusRow}>
						<Text testID="capture-receipt-scan-status" accessibilityLiveRegion="polite" style={styles.title}>
							{building ? labels.steps[2] : labels.scanning}
						</Text>
						{!building && (
							<View style={styles.dots} aria-hidden>
								{DOT_OPACITY.map((outputRange, index) => (
									<Animated.View key={index} style={[styles.dot, { opacity: animate
										? progress.interpolate({ inputRange: [0, 1 / 3, 2 / 3, 1], outputRange })
										: 1 }]} />
								))}
							</View>
						)}
					</View>
					{labels.steps.map((step, index) => (
						<Text key={step} style={[styles.step, index === (building ? 2 : 0) && styles.activeStep]}>
							{index + 1}. {step}
						</Text>
					))}
				</View>
			</View>
			<View style={styles.actions}>
				<Pressable testID="capture-receipt-scan-cancel" accessibilityRole="button" style={styles.action} onPress={onCancel}>
					<Text style={styles.actionLabel}>{labels.cancel}</Text>
				</Pressable>
				<Pressable testID="capture-receipt-scan-change" accessibilityRole="button" style={styles.action} onPress={onChange}>
					<Text style={styles.actionLabel}>{labels.change}</Text>
				</Pressable>
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	card: { gap: 8 },
	body: { gap: 10 },
	thumbnail: { height: THUMBNAIL_HEIGHT, borderRadius: experienceTokens.radius[1], overflow: "hidden", backgroundColor: fe.white },
	beam: { position: "absolute", top: 0, left: 0, right: 0, height: BEAM_HEIGHT },
	details: { backgroundColor: fe.receiptScanPanel, borderRadius: experienceTokens.radius[2], borderWidth: 1, borderColor: fe.line, padding: 12, gap: 3 },
	statusRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 3 },
	title: { flexShrink: 1, color: fe.ink, fontSize: 15, fontWeight: "700" },
	dots: { flexDirection: "row", gap: 3 },
	dot: { width: 4, height: 4, borderRadius: 2, backgroundColor: fe.blue },
	step: { color: fe.muted, fontSize: 12, lineHeight: 16 },
	activeStep: { color: fe.blue, fontWeight: "600" },
	actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
	action: { minHeight: 44, paddingHorizontal: 12, justifyContent: "center", borderWidth: 1, borderColor: fe.line, borderRadius: experienceTokens.radius[2] },
	actionLabel: { color: fe.blue, fontSize: 13, fontWeight: "600" },
});
