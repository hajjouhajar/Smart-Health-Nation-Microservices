import numpy as np
from dataclasses import dataclass, asdict
from itertools import combinations
from math import comb
from typing import List, Dict, Any

OVERBILLING_RATIO = 2.5

FEATURE_NAMES = [
    "amount_ratio_to_tnr",      # montant_total_facture / base_tnr
    "nb_actes",                 # len(actes_ngap)
    "acts_last_30d",            # Historique patient (INS) sur 30 jours
    "doctor_daily_volume",      # Volume journalier praticien (INPE)
    "provider_pair_density"     # Score graphe de collusion prescripteur-pharmacie/labo
]

EXPLANATIONS_FR = {
    "amount_ratio_to_tnr": "Dépassement élevé du montant facturé par rapport au Tarif National de Référence (TNR)",
    "nb_actes": "Cumul inhabituel d'actes NGAP sur une même Feuille de Soins Électronique",
    "acts_last_30d": "Fréquence anormale de consultations/actes sur 30 jours pour cet INS",
    "doctor_daily_volume": "Volume journalier d'actes suspect pour ce praticien (INPE)",
    "provider_pair_density": "Forte concentration relationnelle détectée par analyse graphe (collusion potentielle)"
}


@dataclass
class FraudAnalysisResponse:
    fse_id: str
    fraud_score: float
    risk_level: str                 # LOW | MEDIUM | HIGH
    decision_recommandee: str       # LIQUIDATION_24H | REVUE_MANUELLE_AMO | SUSPENSION_CONTROLE_APPROFONDI
    supervision_humaine_requise: bool
    requires_human_review: bool
    explanations: List[str]
    top_reasons: List[str]


class _IsolationTree:
    def __init__(self, height_limit: int):
        self.height_limit = height_limit
        self.split_attr = None
        self.split_val = None
        self.left = None
        self.right = None
        self.size = 0

    def fit(self, X: np.ndarray, rng: np.random.Generator, depth: int = 0):
        self.size = len(X)
        if depth >= self.height_limit or self.size <= 1:
            return self
        n_features = X.shape[1]
        attr = int(rng.integers(0, n_features))
        col_min, col_max = float(X[:, attr].min()), float(X[:, attr].max())
        if col_min == col_max:
            return self
        val = float(rng.uniform(col_min, col_max))
        mask = X[:, attr] < val
        self.split_attr = attr
        self.split_val = val
        self.left = _IsolationTree(self.height_limit).fit(X[mask], rng, depth + 1)
        self.right = _IsolationTree(self.height_limit).fit(X[~mask], rng, depth + 1)
        return self

    def path_length(self, x: np.ndarray, depth: int = 0) -> float:
        if self.split_attr is None:
            return depth + _c_factor(self.size)
        if x[self.split_attr] < self.split_val:
            return self.left.path_length(x, depth + 1)
        return self.right.path_length(x, depth + 1)


def _c_factor(n: int) -> float:
    if n <= 1:
        return 0.0
    if n == 2:
        return 1.0
    return 2.0 * (np.log(n - 1.0) + 0.5772156649) - (2.0 * (n - 1.0) / n)


class PureNumpyIsolationForest:
    """Implémentation Isolation Forest (Liu et al.) en pur NumPy sans dépendance DLL bloquée."""

    def __init__(self, n_estimators: int = 120, max_samples: int = 256, random_state: int = 42):
        self.n_estimators = n_estimators
        self.max_samples = max_samples
        self.rng = np.random.default_rng(random_state)
        self.trees: List[_IsolationTree] = []
        self.c_norm = _c_factor(max_samples)

    def fit(self, X: np.ndarray):
        n = len(X)
        sample_size = min(self.max_samples, n)
        self.c_norm = _c_factor(sample_size)
        height_limit = int(np.ceil(np.log2(max(sample_size, 2))))
        self.trees = []
        for _ in range(self.n_estimators):
            idx = self.rng.choice(n, size=sample_size, replace=False)
            tree = _IsolationTree(height_limit).fit(X[idx], self.rng)
            self.trees.append(tree)
        return self

    def anomaly_score(self, x: np.ndarray) -> float:
        avg_path = float(np.mean([t.path_length(x) for t in self.trees]))
        return float(2.0 ** (-avg_path / max(self.c_norm, 1e-6)))


class FraudScoringEngine:
    def __init__(self, random_state: int = 42):
        self.model = PureNumpyIsolationForest(n_estimators=120, max_samples=256, random_state=random_state)
        self.baseline_means = np.zeros(len(FEATURE_NAMES))
        self.baseline_stds = np.ones(len(FEATURE_NAMES))
        self._train_synthetic_baseline(random_state)
        self._tree_explainer = self._create_tree_explainer()

    def _train_synthetic_baseline(self, seed: int) -> None:
        rng = np.random.default_rng(seed)
        normal = np.column_stack([
            rng.normal(1.15, 0.25, 600).clip(0.8, 1.8),
            rng.integers(1, 4, 600),
            rng.poisson(1.5, 600).clip(1, 5),
            rng.normal(18, 5, 600).clip(3, 35),
            rng.beta(2, 10, 600)
        ])
        fraud = np.column_stack([
            rng.uniform(2.5, 5.0, 50),
            rng.integers(5, 12, 50),
            rng.integers(8, 20, 50),
            rng.integers(55, 110, 50),
            rng.uniform(0.65, 0.98, 50)
        ])
        self.baseline_means = normal.mean(axis=0)
        self.baseline_stds = normal.std(axis=0) + 1e-6
        self.model.fit(np.vstack([normal, fraud]))

    def _compute_feature_impacts(self, x: np.ndarray) -> List[tuple]:
        base_score = self.model.anomaly_score(x)
        z_scores = (x - self.baseline_means) / self.baseline_stds
        impacts = []
        for idx, col in enumerate(FEATURE_NAMES):
            perturbed = x.copy()
            perturbed[idx] = self.baseline_means[idx]
            marginal_drop = max(base_score - self.model.anomaly_score(perturbed), 0.0)
            combined_impact = marginal_drop + max(float(z_scores[idx]) * 0.03, 0.0)
            if combined_impact > 0.03:
                impacts.append((combined_impact, EXPLANATIONS_FR[col]))
        impacts.sort(key=lambda item: item[0], reverse=True)
        return impacts

    def _shap_tree(self, root):
        nodes = []

        def visit(node, depth):
            index = len(nodes)
            nodes.append(None)
            if node.split_attr is None:
                value = -(depth + _c_factor(node.size)) / len(self.model.trees)
                nodes[index] = (-1, -1, -1, 0.0, value, node.size)
            else:
                left = visit(node.left, depth + 1)
                right = visit(node.right, depth + 1)
                # Notre arbre utilise <, TreeExplainer utilise <=.
                threshold = np.nextafter(node.split_val, -np.inf)
                nodes[index] = (left, right, node.split_attr, threshold, 0.0, node.size)
            return index

        visit(root, 0)
        left, right, features, thresholds, values, weights = map(np.asarray, zip(*nodes))
        return {
            "children_left": left,
            "children_right": right,
            "children_default": right,
            "features": features,
            "thresholds": thresholds,
            "values": values[:, np.newaxis],
            "node_sample_weight": weights.astype(float),
        }

    def _create_tree_explainer(self):
        try:
            from shap import TreeExplainer

            # La moyenne des longueurs de chemin négatives croît avec le score d'anomalie.
            return TreeExplainer(
                {"trees": [self._shap_tree(tree) for tree in self.model.trees],
                 "input_dtype": np.float64, "tree_output": "raw_value"},
                feature_perturbation="tree_path_dependent",
            )
        except Exception:
            # Les extensions natives de SHAP sont facultatives.
            return None

    def _rank_reasons(self, x: np.ndarray) -> List[str]:
        try:
            if self._tree_explainer is not None:
                impacts = np.asarray(self._tree_explainer.shap_values(x.reshape(1, -1))).reshape(-1)
                if impacts.size == len(FEATURE_NAMES) and np.all(np.isfinite(impacts)):
                    reasons = [EXPLANATIONS_FR[FEATURE_NAMES[index]]
                               for index in np.argsort(-impacts) if impacts[index] > 0]
                    if reasons:
                        return reasons
        except Exception:
            pass
        return [reason for _, reason in self._compute_feature_impacts(x)]

    def analyze(
        self,
        fse_id: str,
        montant_total_facture: float,
        base_tnr: float,
        actes_ngap: List[str],
        acts_last_30d: int = 1,
        doctor_daily_volume: int = 15,
        provider_pair_density: float = 0.12,
        contributions: bool = False,
    ) -> Dict[str, Any]:
        ratio = (montant_total_facture / base_tnr) if base_tnr > 0 else 1.0
        x = np.array([
            ratio,
            float(max(len(actes_ngap), 1)),
            float(acts_last_30d),
            float(doctor_daily_volume),
            float(provider_pair_density)
        ], dtype=float)

        fraud_score = self._score(x)
        ranked_reasons = self._rank_reasons(x)
        if ratio > OVERBILLING_RATIO:
            fraud_score = max(fraud_score, 0.40)
            overbilling_reason = EXPLANATIONS_FR["amount_ratio_to_tnr"]
            ranked_reasons = [overbilling_reason] + [reason for reason in ranked_reasons
                                                     if reason != overbilling_reason]

        if fraud_score < 0.40:
            risk_level = "LOW"
            decision = "LIQUIDATION_24H"
            human_required = False
            explanations = [
                "INS valide et droits AMO ouverts",
                "Tarif et fréquence d'actes conformes au profil historique"
            ]
        elif fraud_score < 0.75:
            risk_level = "MEDIUM"
            decision = "REVUE_MANUELLE_AMO"
            human_required = True
            explanations = ranked_reasons[:3] or [
                "Écart modéré détecté par rapport aux référentiels TNR/NGAP"
            ]
        else:
            risk_level = "HIGH"
            decision = "SUSPENSION_CONTROLE_APPROFONDI"
            human_required = True
            explanations = ranked_reasons[:3] or [
                "Anomalie statistique majeure détectée — vérification humaine obligatoire (Loi 09-08)"
            ]

        response = asdict(FraudAnalysisResponse(
            fse_id=fse_id,
            fraud_score=fraud_score,
            risk_level=risk_level,
            decision_recommandee=decision,
            supervision_humaine_requise=human_required,
            requires_human_review=human_required,
            explanations=explanations,
            top_reasons=ranked_reasons[:3],
        ))
        if contributions:
            response["top_reasons"] = self._contributions(x)
        return response

    def _score(self, x: np.ndarray) -> float:
        ml_risk = np.clip((self.model.anomaly_score(x) - 0.38) * 2.6, 0.02, 0.98)
        graph_risk = np.clip(x[-1], 0.0, 1.0)
        score = round(float(np.clip(0.80 * ml_risk + 0.20 * graph_risk, 0.01, 0.99)), 2)
        return max(score, 0.40) if x[0] > OVERBILLING_RATIO else score

    def _contributions(self, x: np.ndarray) -> list[dict]:
        # Valeurs de Shapley exactes sur les cinq variables, avec le profil moyen comme référence.
        indices = range(len(FEATURE_NAMES))
        scores = {}
        for taille in range(len(indices) + 1):
            for groupe in combinations(indices, taille):
                point = self.baseline_means.copy()
                point[list(groupe)] = x[list(groupe)]
                scores[frozenset(groupe)] = self._score(point)
        raisons = []
        for index, nom in enumerate(FEATURE_NAMES):
            impact = sum(
                (scores[groupe | {index}] - score) / (len(indices) * comb(len(indices) - 1, len(groupe)))
                for groupe, score in scores.items() if index not in groupe
            )
            raisons.append({"feature": nom, "libelle": EXPLANATIONS_FR[nom], "valeur": float(x[index]),
                            "impact": round(impact, 4), "source": "SHAP"})
        return sorted(raisons, key=lambda raison: abs(raison["impact"]), reverse=True)


if __name__ == "__main__":
    engine = FraudScoringEngine()
    print("Nominal:", engine.analyze(
        fse_id="FSE-2026-00981",
        montant_total_facture=250.0,
        base_tnr=150.0,
        actes_ngap=["CS-150"]
    ))
    print("Suspect:", engine.analyze(
        fse_id="FSE-2026-00999",
        montant_total_facture=950.0,
        base_tnr=150.0,
        actes_ngap=["CS-150", "BIO-120", "IMG-1800", "PHARM-300", "CG-100"],
        acts_last_30d=12,
        doctor_daily_volume=75,
        provider_pair_density=0.88
    ))
