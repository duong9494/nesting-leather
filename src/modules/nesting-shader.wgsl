struct Uniforms {
    sheet_w: u32, sheet_h: u32, part_w: u32, part_h: u32,
    best_x: u32, best_y: u32, part_stride: u32, candidate_w: u32,
    pixels_per_mm: f32, clearance_mm: f32, geometry_part_index: u32, sheet_padding_px: u32,
    geometry_part_count: u32, reserved_0: u32, reserved_1: u32, position_scale: u32,
    interlocking_preference: u32, reserved_3: u32, reserved_4: u32, reserved_5: u32
}
@group(0) @binding(0) var<uniform> config : Uniforms;
@group(0) @binding(1) var<storage, read_write> sheet_grid : array<atomic<u32>>;
@group(0) @binding(2) var<storage, read> part_grid_rotated : array<u32>;
@group(0) @binding(3) var<storage, read> geometry_data : array<f32>;
@group(0) @binding(4) var<storage, read_write> atomic_best : array<atomic<u32>>;
@group(0) @binding(5) var<storage, read> part_bit_rows : array<u32>;
@group(0) @binding(6) var<storage, read_write> placement_output : array<u32>;
@group(0) @binding(7) var<storage, read> active_part_words : array<u32>;
@group(0) @binding(8) var<storage, read_write> workgroup_best : array<u32>;

var<workgroup> local_max_cost : atomic<u32>;
var<workgroup> local_min_idx : atomic<u32>;

fn get_broadphase_buffer_offset() -> u32 {
    let sheet_workgroups = ((config.sheet_w + 15u) / 16u) *
        ((config.sheet_h + 15u) / 16u);
    let refinement_workgroups = ((33u + 15u) / 16u) * ((33u + 15u) / 16u);
    return max(sheet_workgroups, refinement_workgroups) * 2u;
}

fn get_lowest_set_bit_index(value: u32) -> u32 {
    let lowest_set_bit = value & (~value + 1u);
    return countOneBits(lowest_set_bit - 1u);
}

fn get_geometry_meta(part_index: u32) -> vec4<u32> {
    let meta_offset = 1u + part_index * 4u;
    return vec4<u32>(
        u32(geometry_data[meta_offset]),
        u32(geometry_data[meta_offset + 1u]),
        bitcast<u32>(geometry_data[meta_offset + 2u]),
        bitcast<u32>(geometry_data[meta_offset + 3u])
    );
}

fn geometry_point(vertex_offset: u32, vertex_index: u32, position: vec2<f32>) -> vec2<f32> {
    let offset = vertex_offset + vertex_index * 2u;
    return vec2<f32>(geometry_data[offset], geometry_data[offset + 1u]) + position;
}

fn point_to_segment_distance_squared(point: vec2<f32>, start: vec2<f32>, end: vec2<f32>) -> f32 {
    let segment = end - start;
    let length_squared = dot(segment, segment);
    if (length_squared <= 1e-12) {
        let delta = point - start;
        return dot(delta, delta);
    }
    let projection = clamp(dot(point - start, segment) / length_squared, 0.0, 1.0);
    let delta = point - (start + projection * segment);
    return dot(delta, delta);
}

fn segments_intersect(a: vec2<f32>, b: vec2<f32>, c: vec2<f32>, d: vec2<f32>) -> bool {
    let ab_c = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    let ab_d = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
    let cd_a = (d.x - c.x) * (a.y - c.y) - (d.y - c.y) * (a.x - c.x);
    let cd_b = (d.x - c.x) * (b.y - c.y) - (d.y - c.y) * (b.x - c.x);
    let proper_intersection =
        ((ab_c > 1e-6 && ab_d < -1e-6) || (ab_c < -1e-6 && ab_d > 1e-6)) &&
        ((cd_a > 1e-6 && cd_b < -1e-6) || (cd_a < -1e-6 && cd_b > 1e-6));
    if (proper_intersection) {
        return true;
    }
    return
        (abs(ab_c) <= 1e-6 && point_to_segment_distance_squared(c, a, b) <= 1e-10) ||
        (abs(ab_d) <= 1e-6 && point_to_segment_distance_squared(d, a, b) <= 1e-10) ||
        (abs(cd_a) <= 1e-6 && point_to_segment_distance_squared(a, c, d) <= 1e-10) ||
        (abs(cd_b) <= 1e-6 && point_to_segment_distance_squared(b, c, d) <= 1e-10);
}

fn point_in_geometry(point: vec2<f32>, vertex_offset: u32, vertex_count: u32, position: vec2<f32>) -> bool {
    var inside = false;
    var previous = vertex_count - 1u;
    for (var index = 0u; index < vertex_count; index += 1u) {
        let a = geometry_point(vertex_offset, index, position);
        let b = geometry_point(vertex_offset, previous, position);
        if ((a.y > point.y) != (b.y > point.y)) {
            let crossing_x = (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x;
            if (point.x < crossing_x) {
                inside = !inside;
            }
        }
        previous = index;
    }
    return inside;
}

fn get_broadphase_cell_range(geometry_meta: vec4<u32>, position_px: vec2<f32>) -> vec4<u32> {
    let columns = max(config.reserved_4, 1u);
    let rows = max((config.sheet_h + config.reserved_3 - 1u) / config.reserved_3, 1u);
    let cell_size = f32(max(config.reserved_3, 1u));
    let clearance_px = max(config.clearance_mm, 0.0) * config.pixels_per_mm * 0.5;
    let max_x = min(
        position_px.x + bitcast<f32>(geometry_meta.z) * config.pixels_per_mm + clearance_px,
        f32(config.sheet_w)
    );
    let max_y = min(
        position_px.y + bitcast<f32>(geometry_meta.w) * config.pixels_per_mm + clearance_px,
        f32(config.sheet_h)
    );
    let min_x = max(position_px.x - clearance_px, 0.0);
    let min_y = max(position_px.y - clearance_px, 0.0);
    return vec4<u32>(
        min(u32(floor(min_x / cell_size)), columns - 1u),
        min(u32(floor(min_y / cell_size)), rows - 1u),
        min(u32(floor(max_x / cell_size)), columns - 1u),
        min(u32(floor(max_y / cell_size)), rows - 1u)
    );
}

fn geometry_pair_conflicts(
    placed_index: u32,
    current_meta: vec4<u32>,
    current_position: vec2<f32>,
    clearance_squared: f32
) -> bool {
    let output_base = config.best_x - config.geometry_part_index;
    let placement_offset = (output_base + placed_index) * 3u;
    if (placement_output[placement_offset + 2u] == 0u) {
        return false;
    }

    let previous_meta = get_geometry_meta(placed_index);
    let previous_position = vec2<f32>(
        f32(placement_output[placement_offset]),
        f32(placement_output[placement_offset + 1u])
    ) / (config.pixels_per_mm * f32(max(config.position_scale, 1u)));
    let gap_x = max(
        max(previous_position.x - (current_position.x + bitcast<f32>(current_meta.z)),
            current_position.x - (previous_position.x + bitcast<f32>(previous_meta.z))),
        0.0
    );
    let gap_y = max(
        max(previous_position.y - (current_position.y + bitcast<f32>(current_meta.w)),
            current_position.y - (previous_position.y + bitcast<f32>(previous_meta.w))),
        0.0
    );
    if ((config.interlocking_preference & 2u) == 0u) {
        let overlap_width = min(
            previous_position.x + bitcast<f32>(previous_meta.z),
            current_position.x + bitcast<f32>(current_meta.z)
        ) - max(previous_position.x, current_position.x);
        let overlap_height = min(
            previous_position.y + bitcast<f32>(previous_meta.w),
            current_position.y + bitcast<f32>(current_meta.w)
        ) - max(previous_position.y, current_position.y);
        if (overlap_width > 1e-5 && overlap_height > 1e-5) {
            return true;
        }
    }
    if (config.clearance_mm > 0.0) {
        if (gap_x * gap_x + gap_y * gap_y >= clearance_squared) {
            return false;
        }
    } else if (gap_x > 0.0 || gap_y > 0.0) {
        return false;
    }

    let current_vertex_offset = current_meta.x;
    let current_vertex_count = current_meta.y;
    let previous_vertex_offset = previous_meta.x;
    let previous_vertex_count = previous_meta.y;

    for (var current_index = 0u; current_index < current_vertex_count; current_index += 1u) {
        let current_start = geometry_point(current_vertex_offset, current_index, current_position);
        let current_end = geometry_point(
            current_vertex_offset,
            (current_index + 1u) % current_vertex_count,
            current_position
        );
        for (var previous_edge = 0u; previous_edge < previous_vertex_count; previous_edge += 1u) {
            let previous_start = geometry_point(previous_vertex_offset, previous_edge, previous_position);
            let previous_end = geometry_point(
                previous_vertex_offset,
                (previous_edge + 1u) % previous_vertex_count,
                previous_position
            );
            let edge_gap_x = max(
                max(min(current_start.x, current_end.x) - max(previous_start.x, previous_end.x),
                    min(previous_start.x, previous_end.x) - max(current_start.x, current_end.x)),
                0.0
            );
            let edge_gap_y = max(
                max(min(current_start.y, current_end.y) - max(previous_start.y, previous_end.y),
                    min(previous_start.y, previous_end.y) - max(current_start.y, current_end.y)),
                0.0
            );
            if (
                config.clearance_mm > 0.0 &&
                (edge_gap_x > 0.0 || edge_gap_y > 0.0) &&
                edge_gap_x * edge_gap_x + edge_gap_y * edge_gap_y >= clearance_squared
            ) {
                continue;
            }
            if (segments_intersect(current_start, current_end, previous_start, previous_end)) {
                return true;
            }
            if (config.clearance_mm > 0.0) {
                let minimum_distance_squared = min(
                    min(
                        point_to_segment_distance_squared(current_start, previous_start, previous_end),
                        point_to_segment_distance_squared(current_end, previous_start, previous_end)
                    ),
                    min(
                        point_to_segment_distance_squared(previous_start, current_start, current_end),
                        point_to_segment_distance_squared(previous_end, current_start, current_end)
                    )
                );
                if (minimum_distance_squared < clearance_squared) {
                    return true;
                }
            }
        }
    }
    return
        point_in_geometry(
            geometry_point(current_vertex_offset, 0u, current_position),
            previous_vertex_offset,
            previous_vertex_count,
            previous_position
        ) ||
        point_in_geometry(
            geometry_point(previous_vertex_offset, 0u, previous_position),
            current_vertex_offset,
            current_vertex_count,
            current_position
        );
}

fn geometry_conflicts(target_x: u32, target_y: u32) -> bool {
    let current_meta = get_geometry_meta(config.geometry_part_index);
    let position_scale = f32(select(1u, max(config.reserved_0, 1u), config.reserved_1 > 0u));
    let current_position = vec2<f32>(f32(target_x), f32(target_y)) /
        (config.pixels_per_mm * position_scale);
    let clearance_squared = config.clearance_mm * config.clearance_mm;

    if (config.reserved_5 > 0u && config.geometry_part_index >= 8u) {
        let cell_range = get_broadphase_cell_range(
            current_meta,
            vec2<f32>(f32(target_x), f32(target_y)) / position_scale
        );
        let cell_count = (cell_range.z - cell_range.x + 1u) *
            (cell_range.w - cell_range.y + 1u);
        if (cell_count * config.reserved_5 < config.geometry_part_index) {
            let output_base = config.best_x - config.geometry_part_index;
            for (var cell_y = cell_range.y; cell_y <= cell_range.w; cell_y += 1u) {
                for (var cell_x = cell_range.x; cell_x <= cell_range.z; cell_x += 1u) {
                    let cell_index = cell_y * config.reserved_4 + cell_x;
                    for (var word_index = 0u; word_index < config.reserved_5; word_index += 1u) {
                        let grid_offset = cell_index * config.reserved_5 + word_index;
                        var part_bits = workgroup_best[get_broadphase_buffer_offset() + grid_offset];
                        while (part_bits != 0u) {
                            let part_bit_index = get_lowest_set_bit_index(part_bits);
                            part_bits = part_bits & (part_bits - 1u);
                            let placed_index = word_index * 32u + part_bit_index;
                            if (placed_index >= config.geometry_part_index) {
                                continue;
                            }
                            let placement_offset = (output_base + placed_index) * 3u;
                            if (placement_output[placement_offset + 2u] == 0u) {
                                continue;
                            }
                            let previous_meta = get_geometry_meta(placed_index);
                            let previous_px = vec2<f32>(
                                f32(placement_output[placement_offset]),
                                f32(placement_output[placement_offset + 1u])
                            ) / f32(max(config.position_scale, 1u));
                            let previous_range = get_broadphase_cell_range(previous_meta, previous_px);
                            let first_shared_x = max(cell_range.x, previous_range.x);
                            let first_shared_y = max(cell_range.y, previous_range.y);
                            if (
                                cell_x == first_shared_x &&
                                cell_y == first_shared_y &&
                                geometry_pair_conflicts(
                                    placed_index,
                                    current_meta,
                                    current_position,
                                    clearance_squared
                                )
                            ) {
                                return true;
                            }
                        }
                    }
                }
            }

            let overflow_cell = config.reserved_4 *
                ((config.sheet_h + config.reserved_3 - 1u) / config.reserved_3);
            for (var word_index = 0u; word_index < config.reserved_5; word_index += 1u) {
                let grid_offset = overflow_cell * config.reserved_5 + word_index;
                var part_bits = workgroup_best[get_broadphase_buffer_offset() + grid_offset];
                while (part_bits != 0u) {
                    let part_bit_index = get_lowest_set_bit_index(part_bits);
                    part_bits = part_bits & (part_bits - 1u);
                    let placed_index = word_index * 32u + part_bit_index;
                    if (
                        placed_index < config.geometry_part_index &&
                        geometry_pair_conflicts(
                            placed_index,
                            current_meta,
                            current_position,
                            clearance_squared
                        )
                    ) {
                        return true;
                    }
                }
            }
            return false;
        }
    }

    for (var placed_index = 0u; placed_index < config.geometry_part_index; placed_index += 1u) {
        if (geometry_pair_conflicts(
            placed_index,
            current_meta,
            current_position,
            clearance_squared
        )) {
            return true;
        }
    }
    return false;
}

fn register_placed_part_in_broadphase() {
    if (config.reserved_5 == 0u) {
        return;
    }
    let output_offset = config.best_x * 3u;
    if (placement_output[output_offset + 2u] != 1u) {
        return;
    }

    let part_index = config.geometry_part_index;
    let part_meta = get_geometry_meta(part_index);
    let part_position_px = vec2<f32>(
        f32(placement_output[output_offset]),
        f32(placement_output[output_offset + 1u])
    ) / f32(max(config.position_scale, 1u));
    let cell_range = get_broadphase_cell_range(part_meta, part_position_px);
    let width = cell_range.z - cell_range.x + 1u;
    let height = cell_range.w - cell_range.y + 1u;
    let sheet_cell_count = config.reserved_4 *
        ((config.sheet_h + config.reserved_3 - 1u) / config.reserved_3);
    let overflow_cell = width * height > max(sheet_cell_count / 4u, 16u);
    let first_cell = select(
        cell_range.y * config.reserved_4 + cell_range.x,
        sheet_cell_count,
        overflow_cell
    );
    let last_x = select(cell_range.z, cell_range.x, overflow_cell);
    let last_y = select(cell_range.w, cell_range.y, overflow_cell);
    for (var cell_y = cell_range.y; cell_y <= last_y; cell_y += 1u) {
        for (var cell_x = cell_range.x; cell_x <= last_x; cell_x += 1u) {
            let cell_index = select(
                cell_y * config.reserved_4 + cell_x,
                first_cell,
                overflow_cell
            );
            let grid_offset = cell_index * config.reserved_5 + (part_index >> 5u);
            let broadphase_offset = get_broadphase_buffer_offset();
            workgroup_best[broadphase_offset + grid_offset] =
                workgroup_best[broadphase_offset + grid_offset] | (1u << (part_index & 31u));
        }
    }
}

fn get_bounding_box_overlap_area(
    placed_index: u32,
    current_meta: vec4<u32>,
    current_position: vec2<f32>
) -> f32 {
    let output_base = config.best_x - config.geometry_part_index;
    let placement_offset = (output_base + placed_index) * 3u;
    if (placement_output[placement_offset + 2u] == 0u) {
        return 0.0;
    }

    let previous_meta = get_geometry_meta(placed_index);
    let previous_position = vec2<f32>(
        f32(placement_output[placement_offset]),
        f32(placement_output[placement_offset + 1u])
    ) / (config.pixels_per_mm * f32(max(config.position_scale, 1u)));
    let overlap_width = max(
        min(
            current_position.x + bitcast<f32>(current_meta.z),
            previous_position.x + bitcast<f32>(previous_meta.z)
        ) - max(current_position.x, previous_position.x),
        0.0
    );
    let overlap_height = max(
        min(
            current_position.y + bitcast<f32>(current_meta.w),
            previous_position.y + bitcast<f32>(previous_meta.w)
        ) - max(current_position.y, previous_position.y),
        0.0
    );
    return overlap_width * overlap_height;
}

fn geometry_bounding_box_overlap_area(target_x: u32, target_y: u32) -> f32 {
    let current_meta = get_geometry_meta(config.geometry_part_index);
    let position_scale = f32(select(1u, max(config.reserved_0, 1u), config.reserved_1 > 0u));
    let current_position = vec2<f32>(f32(target_x), f32(target_y)) /
        (config.pixels_per_mm * position_scale);
    var maximum_overlap_area = 0.0;

    if (config.reserved_5 > 0u && config.geometry_part_index >= 8u) {
        let cell_range = get_broadphase_cell_range(
            current_meta,
            vec2<f32>(f32(target_x), f32(target_y)) / position_scale
        );
        let cell_count = (cell_range.z - cell_range.x + 1u) *
            (cell_range.w - cell_range.y + 1u);
        if (cell_count * config.reserved_5 < config.geometry_part_index) {
            let columns = max(config.reserved_4, 1u);
            let rows = max((config.sheet_h + config.reserved_3 - 1u) / config.reserved_3, 1u);
            let sheet_cell_count = columns * rows;
            let broadphase_offset = get_broadphase_buffer_offset();

            for (var cell_y = cell_range.y; cell_y <= cell_range.w; cell_y += 1u) {
                for (var cell_x = cell_range.x; cell_x <= cell_range.z; cell_x += 1u) {
                    let cell_index = cell_y * columns + cell_x;
                    for (var word_index = 0u; word_index < config.reserved_5; word_index += 1u) {
                        let grid_offset = cell_index * config.reserved_5 + word_index;
                        var part_bits = workgroup_best[broadphase_offset + grid_offset];
                        while (part_bits != 0u) {
                            let part_bit_index = get_lowest_set_bit_index(part_bits);
                            part_bits = part_bits & (part_bits - 1u);
                            let placed_index = word_index * 32u + part_bit_index;
                            if (placed_index >= config.geometry_part_index) {
                                continue;
                            }

                            let previous_meta = get_geometry_meta(placed_index);
                            let placement_offset = (
                                config.best_x - config.geometry_part_index + placed_index
                            ) * 3u;
                            let previous_position_px = vec2<f32>(
                                f32(placement_output[placement_offset]),
                                f32(placement_output[placement_offset + 1u])
                            ) / f32(max(config.position_scale, 1u));
                            let previous_range = get_broadphase_cell_range(
                                previous_meta,
                                previous_position_px
                            );
                            let first_shared_x = max(cell_range.x, previous_range.x);
                            let first_shared_y = max(cell_range.y, previous_range.y);
                            if (
                                cell_x == first_shared_x &&
                                cell_y == first_shared_y
                            ) {
                                maximum_overlap_area = max(
                                    maximum_overlap_area,
                                    get_bounding_box_overlap_area(
                                        placed_index,
                                        current_meta,
                                        current_position
                                    )
                                );
                            }
                        }
                    }
                }
            }

            let overflow_cell = sheet_cell_count;
            for (var word_index = 0u; word_index < config.reserved_5; word_index += 1u) {
                let grid_offset = overflow_cell * config.reserved_5 + word_index;
                var part_bits = workgroup_best[broadphase_offset + grid_offset];
                while (part_bits != 0u) {
                    let part_bit_index = get_lowest_set_bit_index(part_bits);
                    part_bits = part_bits & (part_bits - 1u);
                    let placed_index = word_index * 32u + part_bit_index;
                    if (placed_index < config.geometry_part_index) {
                        maximum_overlap_area = max(
                            maximum_overlap_area,
                            get_bounding_box_overlap_area(
                                placed_index,
                                current_meta,
                                current_position
                            )
                        );
                    }
                }
            }

            return maximum_overlap_area;
        }
    }

    for (var placed_index = 0u; placed_index < config.geometry_part_index; placed_index += 1u) {
        maximum_overlap_area = max(
            maximum_overlap_area,
            get_bounding_box_overlap_area(placed_index, current_meta, current_position)
        );
    }

    return maximum_overlap_area;
}

fn sheet_mask_conflicts(position_x: u32, position_y: u32, position_scale: u32) -> bool {
    let pixel_x = position_x / position_scale;
    let pixel_y = position_y / position_scale;
    let sheet_word_stride = config.best_y;
    let part_word_stride = (config.part_w + 31u) / 32u;
    for (var active_idx = 0u; active_idx < config.candidate_w; active_idx += 1u) {
        let active_coordinate = active_part_words[active_idx];
        let py = active_coordinate >> 16u;
        let word = active_coordinate & 0xffffu;
        let mask = part_bit_rows[py * part_word_stride + word];
        let target_x = pixel_x + word * 32u;
        let word_x = target_x >> 5u;
        let shift = target_x & 31u;
        let required_low = mask << shift;
        var required_high = 0u;
        if (shift != 0u) {
            required_high = mask >> (32u - shift);
        }
        let row = (pixel_y + py) * sheet_word_stride;
        let mask_offset = (config.interlocking_preference >> 3u) + row + word_x;
        let available_low = active_part_words[mask_offset];
        if ((available_low & required_low) != required_low) {
            return true;
        }
        if (required_high != 0u) {
            let available_high = active_part_words[mask_offset + 1u];
            if ((available_high & required_high) != required_high) {
                return true;
            }
        }
    }
    return false;
}

@compute @workgroup_size(16, 16, 1)
fn main(
    @builtin(global_invocation_id) id : vec3<u32>,
    @builtin(local_invocation_index) local_index : u32,
    @builtin(workgroup_id) workgroup_id : vec3<u32>
) {
    let target_x = id.x; let target_y = id.y;
    let position_scale = select(1u, max(config.reserved_0, 1u), config.geometry_part_count > 0u);
    let current_part_w = config.part_w;
    let current_part_h = config.part_h;
    let full_candidate_w = (config.sheet_w - current_part_w) * position_scale + 1u;
    let full_candidate_h = (config.sheet_h - current_part_h) * position_scale + 1u;
    let candidate_w = select(full_candidate_w, 2u * position_scale + 1u, config.reserved_1 > 0u);
    let candidate_h = select(full_candidate_h, 2u * position_scale + 1u, config.reserved_1 > 0u);
    var candidate_x = i32(target_x);
    var candidate_y = i32(target_y);
    if (config.reserved_1 > 0u) {
        let coarse_offset = config.best_x * 3u;
        candidate_x = i32(placement_output[coarse_offset]) * i32(position_scale) +
            i32(target_x) - i32(position_scale);
        candidate_y = i32(placement_output[coarse_offset + 1u]) * i32(position_scale) +
            i32(target_y) - i32(position_scale);
    }
    let position_in_bounds = candidate_x >= 0 && candidate_y >= 0 &&
        u32(candidate_x) < full_candidate_w && u32(candidate_y) < full_candidate_h;
    let position_x = u32(max(candidate_x, 0));
    let position_y = u32(max(candidate_y, 0));
    let in_bounds = target_x < candidate_w && target_y < candidate_h && position_in_bounds;
    let inside_sheet_margin =
        position_x >= config.sheet_padding_px &&
        position_y >= config.sheet_padding_px &&
        position_x + current_part_w * position_scale <= config.sheet_w * position_scale - config.sheet_padding_px &&
        position_y + current_part_h * position_scale <= config.sheet_h * position_scale - config.sheet_padding_px;

    let sheet_word_stride = config.best_y;
    let part_word_stride = (current_part_w + 31u) / 32u;
    var collision = false;
    var contact_points = 0u;
    var cost = 0u;

    if (in_bounds && inside_sheet_margin &&
        (config.interlocking_preference & 4u) != 0u) {
        collision = sheet_mask_conflicts(position_x, position_y, position_scale);
    }

    if (in_bounds && inside_sheet_margin && !collision) {
        let active_word_count = select(config.candidate_w, 0u, config.geometry_part_count > 0u);
        for (var active_idx: u32 = 0u; active_idx < active_word_count; active_idx = active_idx + 1u) {
            let active_coordinate = active_part_words[active_idx];
            let py = active_coordinate >> 16u;
            let word = active_coordinate & 0xffffu;
            let part_row = py * part_word_stride;
            let sheet_row = (target_y + py) * sheet_word_stride;
            let above_row = sheet_row - sheet_word_stride;

            let mask = part_bit_rows[part_row + word];
            let target_word_x = target_x + word * 32u;
            let sheet_word_x = target_word_x >> 5u;
            let shift = target_word_x & 31u;
            let low_mask = mask << shift;
            var high_mask = 0u;
            if (shift != 0u) {
                high_mask = mask >> (32u - shift);
            }

            let sheet_low = atomicLoad(&sheet_grid[sheet_row + sheet_word_x]);
            if (config.geometry_part_count == 0u && (sheet_low & low_mask) != 0u) {
                collision = true;
                break;
            }
            var sheet_high = 0u;
            if (high_mask != 0u) {
                sheet_high = atomicLoad(&sheet_grid[sheet_row + sheet_word_x + 1u]);
            }
            if (config.geometry_part_count == 0u && high_mask != 0u && (sheet_high & high_mask) != 0u) {
                collision = true;
                break;
            }

            if (target_y + py > 0u) {
                let above_low = atomicLoad(&sheet_grid[above_row + sheet_word_x]) & low_mask;
                contact_points += countOneBits(above_low);
                if (high_mask != 0u) {
                    let above_high = atomicLoad(&sheet_grid[above_row + sheet_word_x + 1u]) & high_mask;
                    contact_points += countOneBits(above_high);
                }
            } else if (py == 0u) {
                contact_points += countOneBits(mask) * 2u;
            }

            if (target_y + py + 1u < config.sheet_h) {
                let below_row = sheet_row + sheet_word_stride;
                let below_low = atomicLoad(&sheet_grid[below_row + sheet_word_x]) & low_mask;
                contact_points += countOneBits(below_low);
                if (high_mask != 0u) {
                    let below_high = atomicLoad(&sheet_grid[below_row + sheet_word_x + 1u]) & high_mask;
                    contact_points += countOneBits(below_high);
                }
            } else if (py + 1u == current_part_h) {
                contact_points += countOneBits(mask) * 2u;
            }

            if (target_x > 0u) {
                if (shift == 0u) {
                    let left_low_mask = mask << 31u;
                    let left_high_mask = mask >> 1u;
                    contact_points += countOneBits(
                        atomicLoad(&sheet_grid[sheet_row + sheet_word_x - 1u]) & left_low_mask
                    );
                    contact_points += countOneBits(sheet_low & left_high_mask);
                } else {
                    let left_low_mask = mask << (shift - 1u);
                    contact_points += countOneBits(sheet_low & left_low_mask);
                    if (shift > 1u) {
                        let left_high_mask = mask >> (33u - shift);
                        contact_points += countOneBits(sheet_high & left_high_mask);
                    }
                }
            } else {
                if (word == 0u && (mask & 1u) != 0u) {
                    contact_points += 2u;
                }
                var next_mask = 0u;
                if (word + 1u < part_word_stride) {
                    next_mask = part_bit_rows[part_row + word + 1u];
                }
                let left_mask = (mask >> 1u) | (next_mask << 31u);
                contact_points += countOneBits(sheet_low & left_mask);
            }

            if (target_x + current_part_w < config.sheet_w) {
                let right_low_mask = low_mask << 1u;
                let right_high_mask = (high_mask << 1u) | (low_mask >> 31u);
                let right_upper_mask = high_mask >> 31u;
                contact_points += countOneBits(sheet_low & right_low_mask);
                if (right_high_mask != 0u) {
                    contact_points += countOneBits(
                        atomicLoad(&sheet_grid[sheet_row + sheet_word_x + 1u]) & right_high_mask
                    );
                }
                if (right_upper_mask != 0u) {
                    contact_points += countOneBits(
                        atomicLoad(&sheet_grid[sheet_row + sheet_word_x + 2u]) & right_upper_mask
                    );
                }
            } else if (target_x + current_part_w == config.sheet_w) {
                let right_edge_word = (current_part_w - 1u) / 32u;
                let right_edge_bit = (current_part_w - 1u) & 31u;
                if (word == right_edge_word) {
                    contact_points += countOneBits(mask & (1u << right_edge_bit)) * 2u;
                }
            }
        }

        if (config.geometry_part_count > 0u) {
            collision = collision || geometry_conflicts(position_x, position_y);
        }

        if (!collision && inside_sheet_margin) {
            let pixel_x = position_x / position_scale;
            let pixel_y = position_y / position_scale;
            let horizontal_span = config.sheet_w + 1u;
            let contact_score = min(contact_points, config.sheet_w);
            cost = (config.sheet_h - pixel_y) * (2u * horizontal_span) +
                (config.sheet_w - pixel_x) + contact_score;
            if ((config.interlocking_preference & 1u) != 0u) {
                let overlap_area_px = geometry_bounding_box_overlap_area(position_x, position_y) *
                    config.pixels_per_mm * config.pixels_per_mm;
                let overlap_bonus = u32(min(overlap_area_px, 1000000.0)) * 1000u;
                cost += overlap_bonus;
            }
        }
    }

    if (local_index == 0u) {
        atomicStore(&local_max_cost, 0u);
        atomicStore(&local_min_idx, 0xffffffffu);
    }
    workgroupBarrier();

    if (cost > 0u) {
        atomicMax(&local_max_cost, cost);
    }
    workgroupBarrier();

    let workgroup_max = atomicLoad(&local_max_cost);
    let linear_index = id.y * candidate_w + id.x;
    if (cost == workgroup_max && cost > 0u && in_bounds) {
        atomicMin(&local_min_idx, linear_index);
    }
    workgroupBarrier();

    if (local_index == 0u) {
        let best_cost = atomicLoad(&local_max_cost);
        let best_index = atomicLoad(&local_min_idx);
        let workgroups_x = (candidate_w + 15u) / 16u;
        let workgroup_index = workgroup_id.y * workgroups_x + workgroup_id.x;
        workgroup_best[workgroup_index * 2u] = best_cost;
        workgroup_best[workgroup_index * 2u + 1u] = best_index;
    }
}

@compute @workgroup_size(256, 1, 1)
fn reduction_main(@builtin(local_invocation_id) local_invocation_id : vec3<u32>) {
    let position_scale = select(1u, max(config.reserved_0, 1u), config.reserved_1 > 0u);
    let full_candidate_h = (config.sheet_h - config.part_h) * position_scale + 1u;
    let full_candidate_w = (config.sheet_w - config.part_w) * position_scale + 1u;
    let candidate_h = select(full_candidate_h, 2u * position_scale + 1u, config.reserved_1 > 0u);
    let candidate_w = select(full_candidate_w, 2u * position_scale + 1u, config.reserved_1 > 0u);
    let workgroups_x = (candidate_w + 15u) / 16u;
    let workgroups_y = (candidate_h + 15u) / 16u;
    let total_workgroups = workgroups_x * workgroups_y;
    let lane = local_invocation_id.x;
    var lane_max_cost = 0u;
    var lane_min_idx = 0xffffffffu;

    for (var group_index = lane; group_index < total_workgroups; group_index += 256u) {
        let group_cost = workgroup_best[group_index * 2u];
        let group_idx = workgroup_best[group_index * 2u + 1u];
        if (group_cost > lane_max_cost) {
            lane_max_cost = group_cost;
            lane_min_idx = group_idx;
        } else if (group_cost == lane_max_cost && group_cost > 0u) {
            lane_min_idx = min(lane_min_idx, group_idx);
        }
    }

    if (lane == 0u) {
        atomicStore(&local_max_cost, 0u);
        atomicStore(&local_min_idx, 0xffffffffu);
    }
    workgroupBarrier();

    if (lane_max_cost > 0u) {
        atomicMax(&local_max_cost, lane_max_cost);
    }
    workgroupBarrier();

    let final_max_cost = atomicLoad(&local_max_cost);
    if (lane_max_cost == final_max_cost && lane_max_cost > 0u) {
        atomicMin(&local_min_idx, lane_min_idx);
    }
    workgroupBarrier();

    if (lane == 0u) {
        atomicStore(&atomic_best[0], final_max_cost);
        atomicStore(&atomic_best[1], atomicLoad(&local_min_idx));
    }
}

@compute @workgroup_size(1, 1, 1)
fn save_coarse_placement() {
    let output_offset = config.best_x * 3u;
    let best_index = atomicLoad(&atomic_best[1]);
    let candidate_w = config.sheet_w - config.part_w + 1u;
    if (atomicLoad(&atomic_best[0]) == 0u || best_index == 0xffffffffu) {
        placement_output[output_offset] = config.sheet_padding_px;
        placement_output[output_offset + 1u] = config.sheet_padding_px;
    } else {
        placement_output[output_offset] = best_index % candidate_w;
        placement_output[output_offset + 1u] = best_index / candidate_w;
    }
    placement_output[output_offset + 2u] = 2u;
}

@compute @workgroup_size(1, 1, 1)
fn save_refined_placement() {
    let output_offset = config.best_x * 3u;
    let best_index = atomicLoad(&atomic_best[1]);
    if (atomicLoad(&atomic_best[0]) == 0u || best_index == 0xffffffffu) {
        placement_output[output_offset + 2u] = 0u;
        return;
    }

    let candidate_w = 2u * config.reserved_0 + 1u;
    let coarse_x = placement_output[output_offset];
    let coarse_y = placement_output[output_offset + 1u];
    let local_x = best_index % candidate_w;
    let local_y = best_index / candidate_w;
    placement_output[output_offset] = u32(max(
        i32(coarse_x * config.reserved_0) + i32(local_x) - i32(config.reserved_0),
        0
    ));
    placement_output[output_offset + 1u] = u32(max(
        i32(coarse_y * config.reserved_0) + i32(local_y) - i32(config.reserved_0),
        0
    ));
    placement_output[output_offset + 2u] = 1u;
}

@compute @workgroup_size(16, 16, 1)
fn draw_part_main(@builtin(global_invocation_id) id : vec3<u32>) {
    let position_scale = select(1u, max(config.reserved_0, 1u), config.geometry_part_count > 0u);
    let px = id.x; let py = id.y;
    let current_part_w = config.part_w; 
    let current_part_h = config.part_h;
    
    if (px >= current_part_w || py >= current_part_h) { return; }
    let best_index = atomicLoad(&atomic_best[1]);
    if (px == 0u && py == 0u) {
        let output_offset = config.best_x * 3u;
        if (config.reserved_1 == 0u) {
            if (atomicLoad(&atomic_best[0]) == 0u || best_index == 0xffffffffu) {
                placement_output[output_offset + 2u] = 0u;
            } else {
            let candidate_w = select(
                (config.sheet_w - config.part_w) * position_scale + 1u,
                2u * position_scale + 1u,
                config.reserved_1 > 0u
            );
                placement_output[output_offset] = best_index % candidate_w;
                placement_output[output_offset + 1u] = best_index / candidate_w;
                placement_output[output_offset + 2u] = 1u;
            }
        }
        register_placed_part_in_broadphase();
    }
    if (best_index == 0xffffffffu) { return; }
    let candidate_w = select(
        (config.sheet_w - config.part_w) * position_scale + 1u,
        2u * position_scale + 1u,
        config.reserved_1 > 0u
    );
    var best_x = best_index % candidate_w;
    var best_y = best_index / candidate_w;
    if (config.reserved_1 > 0u) {
        let output_offset = config.best_x * 3u;
        best_x = placement_output[output_offset];
        best_y = placement_output[output_offset + 1u];
    }
    
    // 💡 ĐỒNG BỘ: Dùng pitch động thay vì 256 cố định để giảm chi phí bộ nhớ và hỗ trợ kích thước part khác nhau
    let p_idx = py * config.part_stride + px;
    if (part_grid_rotated[p_idx] == 1u) {
        let pixel_x = best_x / position_scale;
        let pixel_y = best_y / position_scale;
        let sheet_word_stride = config.best_y;
        let sheet_idx = (pixel_y + py) * sheet_word_stride + ((pixel_x + px) >> 5u);
        let bit = 1u << ((pixel_x + px) & 31u);
        atomicOr(&sheet_grid[sheet_idx], bit);
    }
}
