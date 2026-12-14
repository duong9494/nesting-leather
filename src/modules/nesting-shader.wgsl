struct Uniforms {
    sheet_w: u32, sheet_h: u32, part_w: u32, part_h: u32,
    best_x: u32, best_y: u32, part_stride: u32, candidate_w: u32,
    pixels_per_mm: f32, clearance_mm: f32, reserved_0: u32, sheet_padding_px: u32,
    reserved_1: u32, part_clearance_px: u32, reserved_2: u32, reserved_3: u32,
    sheet_mask_config: u32, part_grid_offset: u32, part_bit_rows_offset: u32, active_part_words_offset: u32
}

@group(0) @binding(0) var<uniform> config: Uniforms;
@group(0) @binding(1) var<storage, read_write> sheet_grid: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read> part_grid_rotated: array<u32>;
@group(0) @binding(4) var<storage, read_write> atomic_best: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read> part_bit_rows: array<u32>;
@group(0) @binding(6) var<storage, read_write> placement_output: array<u32>;
@group(0) @binding(7) var<storage, read> active_part_words: array<u32>;
@group(0) @binding(8) var<storage, read_write> workgroup_best: array<u32>;

var<workgroup> local_max_cost: atomic<u32>;
var<workgroup> local_min_idx: atomic<u32>;

fn sheet_mask_conflicts(position_x: u32, position_y: u32) -> bool {
    let sheet_word_stride = config.best_y;
    let part_word_stride = (config.part_w + 31u) / 32u;
    let mask_word_offset = config.sheet_mask_config >> 3u;

    for (var active_idx = 0u; active_idx < config.candidate_w; active_idx += 1u) {
        let active_coordinate = active_part_words[config.active_part_words_offset + active_idx];
        let part_y = active_coordinate >> 16u;
        let part_word_x = active_coordinate & 0xffffu;
        let mask = part_bit_rows[config.part_bit_rows_offset + part_y * part_word_stride + part_word_x];
        let target_x = position_x + part_word_x * 32u;
        let sheet_word_x = target_x >> 5u;
        let shift = target_x & 31u;
        let required_low = mask << shift;
        var required_high = 0u;
        if (shift != 0u) {
            required_high = mask >> (32u - shift);
        }

        let row = (position_y + part_y) * sheet_word_stride;
        let mask_offset = mask_word_offset + row + sheet_word_x;
        if ((active_part_words[mask_offset] & required_low) != required_low) {
            return true;
        }
        if (required_high != 0u &&
            (active_part_words[mask_offset + 1u] & required_high) != required_high) {
            return true;
        }
    }
    return false;
}

fn collides_with_sheet(position_x: u32, position_y: u32) -> bool {
    let sheet_word_stride = config.best_y;
    let part_word_stride = (config.part_w + 31u) / 32u;

    for (var active_idx = 0u; active_idx < config.candidate_w; active_idx += 1u) {
        let active_coordinate = active_part_words[config.active_part_words_offset + active_idx];
        let part_y = active_coordinate >> 16u;
        let part_word_x = active_coordinate & 0xffffu;
        let mask = part_bit_rows[config.part_bit_rows_offset + part_y * part_word_stride + part_word_x];
        let target_x = position_x + part_word_x * 32u;
        let sheet_word_x = target_x >> 5u;
        let shift = target_x & 31u;
        let required_low = mask << shift;
        let row = (position_y + part_y) * sheet_word_stride;

        if ((atomicLoad(&sheet_grid[row + sheet_word_x]) & required_low) != 0u) {
            return true;
        }
        if (shift != 0u) {
            let required_high = mask >> (32u - shift);
            if (required_high != 0u &&
                (atomicLoad(&sheet_grid[row + sheet_word_x + 1u]) & required_high) != 0u) {
                return true;
            }
        }
    }
    return false;
}

fn mark_sheet_pixel_with_clearance(pixel_x: u32, pixel_y: u32) {
    let clearance = i32(config.part_clearance_px);
    for (var dy = -clearance; dy <= clearance; dy += 1) {
        for (var dx = -clearance; dx <= clearance; dx += 1) {
            let target_x = i32(pixel_x) + dx;
            let target_y = i32(pixel_y) + dy;
            if (target_x < 0 || target_y < 0 ||
                target_x >= i32(config.sheet_w) || target_y >= i32(config.sheet_h)) {
                continue;
            }
            let x = u32(target_x);
            let y = u32(target_y);
            let sheet_idx = y * config.best_y + (x >> 5u);
            atomicOr(&sheet_grid[sheet_idx], 1u << (x & 31u));
        }
    }
}

@compute @workgroup_size(16, 16, 1)
fn main(
    @builtin(global_invocation_id) id: vec3<u32>,
    @builtin(local_invocation_index) local_index: u32,
    @builtin(workgroup_id) workgroup_id: vec3<u32>
) {
    let candidate_w = config.sheet_w - config.part_w + 1u;
    let candidate_h = config.sheet_h - config.part_h + 1u;
    let in_bounds = id.x < candidate_w && id.y < candidate_h;
    let inside_sheet_margin =
        id.x >= config.sheet_padding_px &&
        id.y >= config.sheet_padding_px &&
        id.x + config.part_w <= config.sheet_w - config.sheet_padding_px &&
        id.y + config.part_h <= config.sheet_h - config.sheet_padding_px;

    var collision = false;
    if (in_bounds && inside_sheet_margin && (config.sheet_mask_config & 4u) != 0u) {
        collision = sheet_mask_conflicts(id.x, id.y);
    }
    if (in_bounds && inside_sheet_margin && !collision) {
        collision = collides_with_sheet(id.x, id.y);
    }

    var cost = 0u;
    if (in_bounds && inside_sheet_margin && !collision) {
        let used_height = id.y + config.part_h;
        let used_width = id.x + config.part_w;
        let row_priority = config.sheet_h - used_height;
        cost = max(
            row_priority * (config.sheet_w + 1u) + (config.sheet_w - used_width),
            1u
        );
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
        let workgroups_x = (candidate_w + 15u) / 16u;
        let workgroup_index = workgroup_id.y * workgroups_x + workgroup_id.x;
        workgroup_best[workgroup_index * 2u] = atomicLoad(&local_max_cost);
        workgroup_best[workgroup_index * 2u + 1u] = atomicLoad(&local_min_idx);
    }
}

@compute @workgroup_size(256, 1, 1)
fn reduce_and_draw_main(@builtin(local_invocation_id) local_invocation_id: vec3<u32>) {
    let candidate_h = config.sheet_h - config.part_h + 1u;
    let candidate_w = config.sheet_w - config.part_w + 1u;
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
        atomicStore(&atomic_best[0], atomicLoad(&local_max_cost));
        atomicStore(&atomic_best[1], atomicLoad(&local_min_idx));
        let output_offset = config.best_x * 3u;
        let best_index = atomicLoad(&local_min_idx);
        if (atomicLoad(&atomic_best[0]) == 0u || best_index == 0xffffffffu) {
            placement_output[output_offset + 2u] = 0u;
        } else {
            placement_output[output_offset] = best_index % candidate_w;
            placement_output[output_offset + 1u] = best_index / candidate_w;
            placement_output[output_offset + 2u] = 1u;
        }
    }
    workgroupBarrier();

    let best_index = atomicLoad(&atomic_best[1]);
    if (best_index == 0xffffffffu) {
        return;
    }
    let best_x = best_index % candidate_w;
    let best_y = best_index / candidate_w;
    let part_pixel_count = config.part_w * config.part_h;
    for (var pixel_index = lane; pixel_index < part_pixel_count; pixel_index += 256u) {
        let px = pixel_index % config.part_w;
        let py = pixel_index / config.part_w;
        let part_index = py * config.part_stride + px;
        if (part_grid_rotated[config.part_grid_offset + part_index] == 1u) {
            mark_sheet_pixel_with_clearance(best_x + px, best_y + py);
        }
    }
}

@compute @workgroup_size(16, 16, 1)
fn draw_part_main(@builtin(global_invocation_id) id: vec3<u32>) {
    let px = id.x;
    let py = id.y;
    if (px >= config.part_w || py >= config.part_h) {
        return;
    }

    let candidate_w = config.sheet_w - config.part_w + 1u;
    let best_index = atomicLoad(&atomic_best[1]);
    let output_offset = config.best_x * 3u;

    if (px == 0u && py == 0u) {
        if (atomicLoad(&atomic_best[0]) == 0u || best_index == 0xffffffffu) {
            placement_output[output_offset + 2u] = 0u;
        } else {
            placement_output[output_offset] = best_index % candidate_w;
            placement_output[output_offset + 1u] = best_index / candidate_w;
            placement_output[output_offset + 2u] = 1u;
        }
    }
    if (best_index == 0xffffffffu) {
        return;
    }

    let best_x = best_index % candidate_w;
    let best_y = best_index / candidate_w;
    let part_index = py * config.part_stride + px;
    if (part_grid_rotated[config.part_grid_offset + part_index] == 1u) {
        mark_sheet_pixel_with_clearance(best_x + px, best_y + py);
    }
}
