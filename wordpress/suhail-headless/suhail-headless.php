<?php
/**
 * Plugin Name: Suhail Headless Deploy
 * Description: Triggers a Netlify rebuild when posts are published, updated or unpublished, so the headless frontend (suhailbhat07.netlify.app) picks up WordPress content. Netlify build hook URL is stored in this site's options, never in the Git repo.
 * Version: 1.0.0
 * Author: Suhail Rashid Bhat
 */

if (!defined('ABSPATH')) {
    exit;
}

const SUHAIL_HOOK_OPTION = 'suhail_netlify_build_hook';
const SUHAIL_DEBOUNCE_KEY = 'suhail_netlify_last_trigger';
const SUHAIL_DEBOUNCE_SECONDS = 60;

/** Fire the Netlify build hook at most once per debounce window. */
function suhail_trigger_netlify_build(string $reason): void
{
    $hook = trim((string) get_option(SUHAIL_HOOK_OPTION, ''));
    if ($hook === '' || !wp_http_validate_url($hook)) {
        return;
    }
    if (get_transient(SUHAIL_DEBOUNCE_KEY)) {
        return; // a rebuild is already queued; Netlify builds the latest content anyway
    }
    set_transient(SUHAIL_DEBOUNCE_KEY, 1, SUHAIL_DEBOUNCE_SECONDS);

    // Non-blocking: publishing in wp-admin should never wait on Netlify.
    wp_remote_post($hook, [
        'timeout'  => 3,
        'blocking' => false,
        'body'     => ['reason' => $reason],
    ]);
}

/** Published post saved or updated. Skip revisions, autosaves and non-published states. */
add_action('save_post_post', function (int $post_id, WP_Post $post, bool $update) {
    if ($post->post_status !== 'publish' || wp_is_post_revision($post_id) || wp_is_post_autosave($post_id)) {
        return;
    }
    suhail_trigger_netlify_build('post-saved');
}, 20, 3);

/** Post unpublished or trashed: it must disappear from the frontend on the next build. */
add_action('transition_post_status', function (string $new_status, string $old_status, WP_Post $post) {
    if ($old_status === 'publish' && $new_status !== 'publish' && $post->post_type === 'post') {
        suhail_trigger_netlify_build('post-unpublished');
    }
}, 10, 3);

/** Settings screen: Settings > Netlify Deploy. */
add_action('admin_menu', function () {
    add_options_page('Netlify Deploy', 'Netlify Deploy', 'manage_options', 'suhail-netlify-deploy', function () {
        if (!current_user_can('manage_options')) {
            return;
        }
        if (isset($_POST['suhail_netlify_build_hook'], $_POST['_wpnonce'])
            && wp_verify_nonce(sanitize_text_field(wp_unslash($_POST['_wpnonce'])), 'suhail_netlify_save')) {
            update_option(SUHAIL_HOOK_OPTION, esc_url_raw(wp_unslash($_POST['suhail_netlify_build_hook'])));
            echo '<div class="updated"><p>Saved.</p></div>';
        }
        $value = esc_attr((string) get_option(SUHAIL_HOOK_OPTION, ''));
        echo '<div class="wrap"><h1>Netlify Deploy</h1>';
        echo '<p>Paste the Netlify build hook URL (Netlify: Site settings &rarr; Build &amp; deploy &rarr; Build hooks). Publishing a post will then rebuild the site automatically.</p>';
        echo '<form method="post">';
        wp_nonce_field('suhail_netlify_save');
        echo '<input type="url" name="suhail_netlify_build_hook" value="' . $value . '" style="width:100%;max-width:640px" placeholder="https://api.netlify.com/build_hooks/...">';
        submit_button('Save');
        echo '</form></div>';
    });
});
