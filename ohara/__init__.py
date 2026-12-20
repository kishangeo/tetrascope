"""TetraScope: O'Hara CMAS and Yoder & Tilley basalt-tetrahedron projections.

Author: Kishan Tiwari
"""
from .api import (Composition, InputError, available_projections, classify,
                  project, project_spec, report)
from .geometry import ProjectionError

__all__ = ["Composition", "InputError", "ProjectionError",
           "available_projections", "classify", "project", "project_spec",
           "report"]
