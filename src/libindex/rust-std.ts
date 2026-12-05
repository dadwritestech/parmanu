import type { Sym } from './store';

/**
 * Rust's standard library, for images without the `rust-src` component (parmanu-polyglot has none and runs offline, so
 * `Vec`, `Option` and `HashMap` would otherwise be invisible and `Vec::pushh` would be judged against `syn::Vec`).
 * Names only, the stable inherent and common trait methods; rustc's own E0599 text carries the signatures.
 */
const TABLE: Record<string, string> = {
  'std::vec::Vec':
    'new with_capacity capacity reserve reserve_exact shrink_to_fit shrink_to into_boxed_slice truncate as_slice as_mut_slice as_ptr as_mut_ptr set_len swap_remove insert remove retain retain_mut dedup_by_key dedup_by dedup push pop append drain clear len is_empty split_off resize_with resize extend_from_slice extend_from_within leak splice extract_if first last get get_mut iter iter_mut contains sort sort_by sort_by_key sort_unstable sort_unstable_by sort_unstable_by_key binary_search binary_search_by binary_search_by_key reverse windows chunks chunks_exact rchunks split_at split_first split_last concat join to_vec into_iter swap fill fill_with rotate_left rotate_right starts_with ends_with iter_mut first_mut last_mut copy_from_slice clone_from_slice',
  'std::string::String':
    'new with_capacity from from_utf8 from_utf8_lossy into_bytes as_str as_mut_str push_str capacity reserve shrink_to_fit push as_bytes truncate pop remove retain insert insert_str len is_empty split_off clear drain replace_range into_boxed_str chars char_indices bytes lines split split_whitespace trim trim_start trim_end starts_with ends_with contains find rfind replace replacen to_uppercase to_lowercase to_ascii_uppercase to_ascii_lowercase parse repeat get is_char_boundary split_at strip_prefix strip_suffix eq_ignore_ascii_case rsplit splitn rsplitn split_once rsplit_once matches is_ascii to_string chars rev',
  'std::primitive::str':
    'len is_empty is_char_boundary as_bytes as_ptr get split_at chars char_indices bytes split_whitespace split_ascii_whitespace lines contains starts_with ends_with find rfind split split_inclusive rsplit split_terminator splitn rsplitn split_once rsplit_once matches match_indices trim trim_start trim_end trim_matches trim_start_matches trim_end_matches strip_prefix strip_suffix parse is_ascii eq_ignore_ascii_case to_ascii_uppercase to_ascii_lowercase replace replacen to_lowercase to_uppercase repeat to_string to_owned char_count',
  'std::option::Option':
    'is_some is_some_and is_none is_none_or as_ref as_mut as_deref as_deref_mut expect unwrap unwrap_or unwrap_or_else unwrap_or_default unwrap_unchecked map inspect map_or map_or_else ok_or ok_or_else iter iter_mut and and_then filter or or_else xor insert get_or_insert get_or_insert_with take take_if replace zip unzip copied cloned transpose flatten is_some_and',
  'std::result::Result':
    'is_ok is_ok_and is_err is_err_and ok err as_ref as_mut map map_or map_or_else map_err inspect inspect_err as_deref iter expect unwrap unwrap_or_default expect_err unwrap_err and and_then or or_else unwrap_or unwrap_or_else copied cloned transpose flatten',
  'std::collections::HashMap':
    'new with_capacity capacity keys into_keys values values_mut into_values iter iter_mut len is_empty drain retain extract_if clear reserve shrink_to_fit entry get get_key_value contains_key get_mut insert remove remove_entry',
  'std::collections::hash_map::Entry': 'or_insert or_insert_with or_insert_with_key key and_modify or_default insert_entry',
  'std::collections::HashSet':
    'new with_capacity capacity iter len is_empty drain retain clear reserve shrink_to_fit difference symmetric_difference intersection union contains get insert replace remove take is_disjoint is_subset is_superset',
  'std::collections::BTreeMap':
    'new clear get get_key_value first_key_value pop_first last_key_value pop_last contains_key get_mut insert remove remove_entry retain append range range_mut entry split_off iter iter_mut keys values values_mut len is_empty into_keys into_values',
  'std::collections::BTreeSet':
    'new range difference symmetric_difference intersection union clear contains get is_disjoint is_subset is_superset first last pop_first pop_last insert replace remove take retain append split_off iter len is_empty',
  'std::collections::VecDeque':
    'new with_capacity get get_mut swap capacity reserve shrink_to_fit truncate iter iter_mut as_slices len is_empty range drain clear contains front front_mut back back_mut pop_front pop_back push_front push_back swap_remove_front swap_remove_back insert remove split_off append retain resize make_contiguous rotate_left rotate_right binary_search',
  'std::collections::BinaryHeap': 'new with_capacity peek peek_mut push pop into_sorted_vec append retain iter capacity len is_empty drain clear into_vec',
  'std::collections::LinkedList': 'new append iter iter_mut is_empty len clear contains front front_mut back back_mut push_front pop_front push_back pop_back split_off retain',
  'std::boxed::Box': 'new pin new_uninit into_raw from_raw leak into_inner as_ref as_mut downcast',
  'std::rc::Rc': 'new new_cyclic pin try_unwrap into_inner into_raw from_raw downgrade weak_count strong_count get_mut ptr_eq make_mut unwrap_or_clone clone as_ptr',
  'std::rc::Weak': 'new upgrade strong_count weak_count ptr_eq as_ptr',
  'std::sync::Arc': 'new new_cyclic pin try_unwrap into_inner into_raw from_raw downgrade weak_count strong_count get_mut ptr_eq make_mut unwrap_or_clone clone as_ptr',
  'std::cell::RefCell': 'new into_inner replace replace_with swap borrow try_borrow borrow_mut try_borrow_mut as_ptr get_mut take',
  'std::cell::Cell': 'new set swap replace into_inner get get_mut take update',
  'std::ptr::NonNull': 'dangling new new_unchecked as_ptr as_ref as_mut cast from add',
  'std::iter::Iterator':
    'next size_hint count last advance_by nth step_by chain zip intersperse map for_each filter filter_map enumerate peekable skip_while take_while map_while skip take scan flat_map flatten fuse inspect by_ref collect partition try_fold try_for_each fold reduce try_reduce all any find find_map position rposition max min max_by_key max_by min_by_key min_by rev unzip copied cloned cycle sum product cmp partial_cmp eq ne lt le gt ge is_sorted is_sorted_by is_sorted_by_key',
  'std::iter::DoubleEndedIterator': 'next_back advance_back_by nth_back try_rfold rfold rfind',
  'std::iter::Peekable': 'peek peek_mut next_if next_if_eq',
  'std::char': 'is_alphabetic is_alphanumeric is_ascii is_ascii_alphabetic is_ascii_alphanumeric is_ascii_digit is_ascii_lowercase is_ascii_uppercase is_ascii_punctuation is_ascii_whitespace is_control is_digit is_lowercase is_numeric is_uppercase is_whitespace to_ascii_lowercase to_ascii_uppercase to_digit to_lowercase to_uppercase len_utf8 from_digit from_u32 eq_ignore_ascii_case encode_utf8',
  'std::primitive::i64':
    'abs pow checked_add checked_sub checked_mul checked_div checked_rem checked_pow saturating_add saturating_sub saturating_mul wrapping_add wrapping_sub wrapping_mul overflowing_add overflowing_mul rem_euclid div_euclid signum is_positive is_negative min max clamp count_ones leading_zeros trailing_zeros to_string from_str_radix abs_diff isqrt ilog10 ilog2 MAX MIN',
  'std::fmt': 'Display Debug Formatter Result Write write format',
  'std::cmp': 'Ordering Ord PartialOrd Eq PartialEq max min Reverse',
  'std::cmp::Ordering': 'Less Equal Greater is_eq is_ne is_lt is_gt is_le is_ge reverse then then_with',
  'std::mem': 'swap replace take drop forget size_of size_of_val align_of',
  'std::collections': 'HashMap HashSet BTreeMap BTreeSet VecDeque BinaryHeap LinkedList hash_map btree_map',
  'std::rc': 'Rc Weak',
  'std::cell': 'Cell RefCell Ref RefMut OnceCell',
  'std::sync': 'Arc Mutex RwLock Condvar Barrier Once OnceLock mpsc atomic Weak',
  'std::sync::Mutex': 'new lock try_lock is_poisoned into_inner get_mut',
  'std::ptr': 'NonNull null null_mut eq read write swap replace drop_in_place addr_of addr_of_mut',
  'std::iter': 'Iterator IntoIterator DoubleEndedIterator ExactSizeIterator FromIterator Peekable once repeat empty from_fn successors zip',
  'std::str': 'FromStr Chars CharIndices Bytes Lines Split from_utf8',
  'std::convert': 'From Into TryFrom TryInto AsRef AsMut Infallible',
};

export function rustStd(): Sym[] {
  const syms: Sym[] = [];
  for (const [pkg, names] of Object.entries(TABLE)) {
    const short = pkg.split('::').pop()!;
    // `Vec`, `Option`, `HashMap` are also reachable as `std::Vec`-style short containers via containersNamed.
    for (const name of new Set(names.split(/\s+/).filter(Boolean)))
      syms.push({ lang: 'rust', pkg, name, kind: /^[A-Z]/.test(name) ? 'type' : 'fn', sig: `${short}::${name}`, src: 'std' });
  }
  for (const c of ['std', 'core', 'alloc']) syms.push({ lang: 'rust', pkg: '(crates)', name: c, kind: 'crate', sig: c, src: 'std' });
  return syms;
}
